/**
 * site-config.ts（Workers 版）— 替代 node:fs/promises 文件读写
 *
 * 对应原 src/lib/site-config.ts。
 * 存储层改为 D1 单行表 + 乐观锁（revision 列），替代"文件 rename 原子替换 + 进程内 writeQueue"。
 *
 * 调用方式：
 *   const ctx = event.context.storage; // 或注入的 env
 *   const config = await readSiteConfig(env.DB);
 *   const saved = await saveSiteConfig(env.DB, value);
 */

import { randomUUID } from './web-crypto';
import { readConfigRaw, writeConfigRaw } from './d1';
import { parseSiteConfig, ConfigError, MAX_CONFIG_BYTES } from './site-config-validation';
import { DEFAULT_SITE, type SiteConfig } from './site-config-types';
import { getEnvSources } from './env-sources';
import { getEnvLiveSources } from './env-live-sources';
import { getEnvSubscriptions } from './env-subscriptions';
import { getEnvRecommendSource } from './env-recommend-source';
import { getEnvImageMode } from './env-image-mode';
import { getSourcePresets, refreshCatalogSubscription } from './source-presets';

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * 读取全站配置。
 * D1 表中无数据时，从环境变量初始化（与原文件 ENOENT 分支等价）。
 * Workers 无进程内写队列：并发写由 D1 乐观锁兜底。
 */
export async function readSiteConfig(db: D1Database): Promise<SiteConfig> {
  const row = await readConfigRaw(db);
  // D1 哨兵：迁移种子行 data='{}' 视为「尚未配置」（等价 Node 版文件的 ENOENT 分支）
  const hasData = row && row.data.trim() !== '' && row.data !== '{}';
  if (hasData) {
    if (byteLength(row.data) > MAX_CONFIG_BYTES) throw new ConfigError('配置文件过大', 500);
    const config = parseSiteConfig(JSON.parse(row.data));
    return { ...config, subscriptions: await refreshCatalogSubscription(db, config.subscriptions) };
  }
  return {
    version: 1,
    revision: 0,
    site: {
      ...DEFAULT_SITE,
      recommendSource: getEnvRecommendSource() ?? DEFAULT_SITE.recommendSource,
      imageMode: getEnvImageMode() ?? DEFAULT_SITE.imageMode,
    },
    sources: getEnvSources().map((s) => ({ ...s, enabled: true })),
    liveSources: getEnvLiveSources().map((s) => ({ ...s, enabled: true })),
    subscriptions: getEnvSubscriptions().length
      ? getEnvSubscriptions().map((s) => ({ ...s, name: s.name || '预置订阅', enabled: true }))
      : await getSourcePresets(db),
  };
}

/**
 * 保存全站配置。乐观锁：revision 不匹配返回 409 语义。
 * 成功返回新 revision 的完整配置；失败抛出 ConfigError。
 */
export async function saveSiteConfig(
  db: D1Database,
  value: unknown,
): Promise<SiteConfig> {
  const config = parseSiteConfig(value);
  const current = await readSiteConfig(db);
  if (config.revision !== current.revision) {
    throw new ConfigError('配置已被其他页面更新，请重新加载后再保存', 409);
  }
  const saved: SiteConfig = { ...config, revision: current.revision + 1 };
  const contents = JSON.stringify(saved, null, 2);
  if (byteLength(contents) > MAX_CONFIG_BYTES) throw new ConfigError('配置内容过大', 413);

  const ok = await writeConfigRaw(db, contents, current.revision);
  if (!ok) {
    // 并发写入冲突（两个请求同时读到相同 revision）
    throw new ConfigError('配置已被其他页面更新，请重新加载后再保存', 409);
  }
  return saved;
}

export { ConfigError, MAX_CONFIG_BYTES, randomUUID };
