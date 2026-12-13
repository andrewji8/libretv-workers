/**
 * source-presets.ts（Workers 版）— 替代 node:fs/promises 读取 source-presets.json
 *
 * 对应原 src/lib/source-presets.ts。
 * 存储层改为 D1 source_presets 单行表。
 */

import type { CatalogSnapshot } from './source-catalog';
import { includeBuiltinSources } from './source-catalog';
import type { ManagedSubscription } from './site-config-types';
import { DEFAULT_SITE } from './site-config-types';
import { parseSiteConfig } from './site-config-validation';
import { readPresetsRaw, writePresetsRaw } from './d1';

const EMPTY_SNAPSHOT: CatalogSnapshot = {
  version: 2,
  name: '资源目录统一源快照',
  catalogSource: '',
  syncedAt: '1970-01-01T00:00:00.000Z',
  sources: [],
  liveSources: [],
  subscriptions: [],
};

/**
 * 读取源快照。D1 中无记录时返回空快照（等价于原文件 ENOENT 分支）。
 * 与原版保持一致：损坏的数据必须报错，不能静默覆盖。
 */
export async function readCatalogSnapshot(db: D1Database): Promise<CatalogSnapshot> {
  const raw = await readPresetsRaw(db);
  if (raw === null) return { ...EMPTY_SNAPSHOT };
  let value: CatalogSnapshot;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('资源目录快照 JSON 解析失败');
  }
  if (!value || value.version !== 2 || typeof value.catalogSource !== 'string'
    || !Number.isFinite(Date.parse(value.syncedAt))) {
    throw new Error('资源目录快照版本、地址或同步时间无效');
  }
  if (value.catalogSource) includeBuiltinSources(value);
  parseSiteConfig({
    version: 1,
    revision: 0,
    site: DEFAULT_SITE,
    sources: value.sources,
    liveSources: value.liveSources,
    subscriptions: value.subscriptions,
  });
  return value;
}

/** 保存源快照（由 Cron Worker 调用） */
export async function writeCatalogSnapshot(
  db: D1Database,
  value: CatalogSnapshot,
): Promise<void> {
  await writePresetsRaw(db, JSON.stringify(value), value.syncedAt, value.catalogSource);
}

/** 与原版相同的逻辑：从快照中提取目录订阅 */
export async function getSourcePresets(db: D1Database): Promise<ManagedSubscription[]> {
  const value = await readCatalogSnapshot(db);
  if (!value.catalogSource) return [];
  return parseSiteConfig({
    version: 1,
    revision: 0,
    site: DEFAULT_SITE,
    sources: [],
    liveSources: [],
    subscriptions: [{
      name: '资源目录自动更新',
      url: value.catalogSource,
      enabled: true,
      syncedAt: Date.parse(value.syncedAt),
      sources: value.sources,
      liveSources: value.liveSources,
    }],
  }).subscriptions;
}

/**
 * 合并已保存的启停选择：保存的 enabled 优先，
 * 仅替换"资源目录自动更新"订阅的源列表。
 */
export async function refreshCatalogSubscription(
  db: D1Database,
  subscriptions: ManagedSubscription[],
): Promise<ManagedSubscription[]> {
  if (!subscriptions.length) return subscriptions;
  const snapshot = await readCatalogSnapshot(db);
  if (!snapshot.catalogSource || !subscriptions.some((s) => s.url === snapshot.catalogSource)) {
    return subscriptions;
  }
  const [current] = await getSourcePresets(db);
  if (!current) return subscriptions;
  return subscriptions.map((s) => {
    if (s.url !== current.url) return s;
    const merge = (kind: 'sources' | 'liveSources') =>
      (current[kind] ?? []).map((item) => {
        const old = s[kind]?.find((prev) => prev.key === item.key || prev.url === item.url);
        return { ...item, enabled: old?.enabled ?? item.enabled };
      });
    return {
      ...s,
      syncedAt: current.syncedAt,
      sources: merge('sources'),
      liveSources: merge('liveSources'),
    };
  });
}
