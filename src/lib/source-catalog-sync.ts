/**
 * source-catalog-sync.ts（Workers 版）— 资源目录定时刷新核心逻辑
 *
 * 对应原 src/lib/source-catalog-sync.ts。
 * 变更：
 *   - 读 tvbox-catalog.json：改为读 D1（catalog_defs 表，见 schema 注释）
 *     或部署者通过 /api/admin/catalog 导入后写入 D1；
 *   - 写 source-presets.json / source-sync-report.json：改为 D1 事务写入；
 *   - 锚点/槽位/有界并发逻辑与原实现等价。
 *
 * 纯点播部署说明：DRPY_ENABLED=0，includeBuiltinSources 只注入央视源。
 */

import { fetchUpstream } from './fetch-utils';
import { checkUpstreamAllowed } from './ssrf';
import { parseSubscriptionJson, parseSubscriptionPayload, withSkipped, describeParseStats } from './tvbox-parser';
import type { SourceListPayload, SubscriptionParseStats } from './types';
import { DEFAULT_SITE } from './site-config-types';
import { parseSiteConfig } from './site-config-validation';
import { assembleCatalog, includeBuiltinSources, catalogUrl, nextCatalogSlot, latestCatalogSlot, type CatalogSnapshot } from './source-catalog';
import { writeSyncReportRaw, readSyncReportRaw } from './d1';
import { readCatalogSnapshot, writeCatalogSnapshot } from './source-presets';

/**
 * 私有目录定义（原 tvbox-catalog.json 的 D1 等价物）。
 * 部署者通过管理接口写入；不存在时刷新直接跳过（与原实现一致）。
 */
export interface SourceCatalog {
  sourceUrl: string;
  fetchedAt: string;
  groups: Record<string, Array<{ name: string; url: string; description: string }>>;
}

export interface CronEnv {
  DB: D1Database;
  CACHE?: unknown;
  DRPY_ENABLED?: string;
  [key: string]: unknown;
}

export async function readSourceCatalogFromDb(db: D1Database): Promise<SourceCatalog | null> {
  const row = await db
    .prepare("SELECT data FROM catalog_defs WHERE id = 1")
    .first<{ data: string }>();
  if (!row) return null;
  const value = JSON.parse(row.data) as SourceCatalog;
  if (!value || typeof value.sourceUrl !== 'string') return null;
  return value;
}

interface Result {
  name: string; url: string; success: boolean; retained?: boolean; error?: string;
  vodCount?: number; liveCount?: number; stats?: SubscriptionParseStats;
}

async function fetchFeed(name: string, url: string, previous: CatalogSnapshot): Promise<{ feed: { name: string; url: string; payload: SourceListPayload; syncedAt?: number }; result: Result }> {
  const response = await fetchUpstream(url, { timeoutMs: 8000, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`订阅地址返回 HTTP ${response.status}`);
  const text = await response.text();
  if (new TextEncoder().encode(text).length > 3 * 1024 * 1024) throw new Error('订阅内容超过 3 MiB');
  const parsed = parseSubscriptionPayload(parseSubscriptionJson(text));
  const sources = [];
  for (const source of parsed.sources) {
    const verdict = await checkUpstreamAllowed(source.url);
    if (verdict.ok) {
      const detail = source.detail && (await checkUpstreamAllowed(source.detail)).ok ? source.detail : undefined;
      sources.push({ ...source, detail });
    }
  }
  const liveSources = [];
  for (const source of parsed.liveSources) {
    const verdict = await checkUpstreamAllowed(source.url);
    if (verdict.ok) {
      const epg = source.epg && (await checkUpstreamAllowed(source.epg)).ok ? source.epg : undefined;
      liveSources.push({ ...source, epg });
    }
  }
  const stats = withSkipped(parsed.stats, 'invalidUrl', parsed.sources.length + parsed.liveSources.length - sources.length - liveSources.length);
  if (!sources.length && !liveSources.length) throw new Error(`未导入可用源：${describeParseStats(stats)}`);
  const old = previous.subscriptions.find((s) => catalogUrl(s.url, 'subscription') === catalogUrl(url, 'subscription'));
  return { feed: { name, url, payload: { sources, liveSources, stats }, syncedAt: old?.syncedAt }, result: { name, url, success: true, vodCount: sources.length, liveCount: liveSources.length, stats } };
}

function previousPayload(snapshot: CatalogSnapshot, url: string): SourceListPayload | undefined {
  const belongs = (s: { subscriptionUrls: string[] }) => s.subscriptionUrls.includes(url);
  const sources = snapshot.sources.filter(belongs).map(({ subscriptionUrls, ...s }) => { void subscriptionUrls; return s; });
  const liveSources = snapshot.liveSources.filter(belongs).map(({ subscriptionUrls, ...s }) => { void subscriptionUrls; return s; });
  return sources.length || liveSources.length ? { sources, liveSources } : undefined;
}

/**
 * 执行一轮完整刷新（Cron Worker 每次调用的主体）。
 * 全部失败时只写报告、保留旧快照（与原实现一致）。
 */
export async function refreshSourceCatalog(
  env: CronEnv,
  now: number = Date.now(),
): Promise<CatalogSnapshot> {
  const db = env.DB;
  const catalog = await readSourceCatalogFromDb(db);
  if (!catalog || !catalog.sourceUrl || !Object.values(catalog.groups).some((items) => items.length)) {
    throw new Error('私有资源目录未配置，跳过刷新');
  }
  const previous = await readCatalogSnapshot(db);
  const unique = new Map<string, { name: string; url: string }>();
  for (const item of Object.values(catalog.groups).flat()) {
    const url = catalogUrl(item.url, 'subscription');
    if (!unique.has(url)) unique.set(url, { name: item.name, url });
  }
  const entries = [...unique.values()];
  const results: Result[] = [];
  const feeds: Parameters<typeof assembleCatalog>[0] = [];

  // 有界并发：每批 4 个入口，按目录顺序组装（最快返回者不改变源名称）
  for (let index = 0; index < entries.length; index += 4) {
    const batch = await Promise.all(
      entries.slice(index, index + 4).map(async (entry) => {
        try {
          const { feed, result } = await fetchFeed(entry.name, entry.url, previous);
          return { feed: { ...entry, ...feed }, result };
        } catch (error) {
          const payload = previousPayload(previous, entry.url);
          const old = previous.subscriptions.find((s) => catalogUrl(s.url, 'subscription') === catalogUrl(entry.url, 'subscription'));
          return {
            feed: { ...entry, payload, syncedAt: old?.syncedAt },
            result: {
              name: entry.name, url: entry.url, success: false,
              retained: !!payload,
              error: error instanceof Error ? error.message : String(error),
            } as Result,
          };
        }
      }),
    );
    for (const item of batch) {
      feeds.push({ name: item.feed.name, url: item.feed.url, payload: item.feed.payload, syncedAt: item.feed.syncedAt });
      results.push({ ...item.result, name: item.feed.name || item.result.name });
    }
  }

  const successful = results.filter((r) => r.success).length;
  const snapshot = await includeBuiltinSources(
    await assembleCatalog(feeds, new Date(now).toISOString(), catalog.sourceUrl),
    env,
  );
  parseSiteConfig({
    version: 1, revision: 0, site: DEFAULT_SITE,
    sources: snapshot.sources, liveSources: snapshot.liveSources, subscriptions: snapshot.subscriptions,
  });

  if (successful) await writeCatalogSnapshot(db, snapshot);

  await writeSyncReportRaw(
    db,
    JSON.stringify({
      attemptedAt: new Date(now).toISOString(),
      nextRunAt: new Date(nextCatalogSlot(now)).toISOString(),
      total: entries.length,
      successful,
      failed: entries.length - successful,
      uniqueVodSources: successful ? snapshot.sources.length : previous.sources.length,
      uniqueLiveSources: successful ? snapshot.liveSources.length : previous.liveSources.length,
      results,
    }),
    new Date(now).toISOString(),
  );

  if (!successful) throw new Error('全部订阅刷新失败，旧快照已保留，详见 source-sync-report');
  return snapshot;
}

/**
 * Cron 入口：检查锚点槽位，仅在新槽位时刷新（等价原 checkCatalogSchedule）。
 * 原实现每分钟检查 + 4 天周期；Cron Triggers 按天触发后由这里做槽位判定。
 */
export async function checkCatalogSchedule(env: CronEnv, now: number = Date.now()): Promise<boolean> {
  const db = env.DB;
  const snapshot = await readCatalogSnapshot(db);
  let lastAttempt = Date.parse(snapshot.syncedAt);
  const report = await readSyncReportRaw(db);
  if (report) {
    lastAttempt = Math.max(lastAttempt, Date.parse(report.executed_at) || 0, 0);
  }
  if (!Number.isFinite(lastAttempt)) throw new Error('资源目录同步时间无效');
  if (lastAttempt >= latestCatalogSlot(now)) {
    console.info(`[libraryTV] 资源目录槽位未到期，跳过（lastAttempt=${new Date(lastAttempt).toISOString()}）`);
    return false;
  }
  await refreshSourceCatalog(env, now);
  console.info(`[libraryTV] 资源目录已更新：${snapshot.sources.length} 点播`);
  return true;
}
