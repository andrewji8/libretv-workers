/**
 * cf-context.ts — OpenNext for Cloudflare 绑定的统一访问层
 *
 * OpenNext 的 worker 入口会在每个请求设置
 *   globalThis[Symbol.for('__cloudflare-context__')] = { env, cf, ctx }
 * 因此 `getCloudflareContext().env` 就是 wrangler.jsonc 里的
 * [vars] + d1_databases(DB) + kv_namespaces(CACHE) 等绑定。
 *
 * 与旧的 next-on-workers（已下架）不同：env 不在 Next route handler 的第二参数 ctx 上，
 * 而在全局 context。这里做惰性 + 缓存 + 回退：
 *   - getCfEnvSync：请求上下文内同步取（worker 已设好）；SSG/顶层调用会抛，被 catch 后回退 holder/process.env；
 *   - 命中后缓存到 isolate 级（env 在同一 isolate 内对每个请求都是同一引用，缓存安全）。
 */

import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { D1Database, CacheNs } from './cf-types';

type EnvMap = Record<string, unknown>;

let cachedEnv: EnvMap | null = null;

/** 同步取当前 isolate 的 Cloudflare env（vars + 绑定）。请求上下文内有效。 */
export function getCfEnvSync(): EnvMap {
  if (cachedEnv) return cachedEnv;
  try {
    const c = getCloudflareContext();
    const env = (c && (c.env as EnvMap)) || {};
    if (Object.keys(env).length) {
      cachedEnv = env;
      return env;
    }
  } catch {
    /* SSG / 尚未由 worker 初始化：回退到调用方 holder / process.env */
  }
  return cachedEnv ?? {};
}

/** 异步取（node 运行时本地开发 `next dev` 下可经 wrangler getPlatformProxy 拿全）。 */
export async function getCfEnvAsync(): Promise<EnvMap> {
  if (cachedEnv) return cachedEnv;
  try {
    const c = await getCloudflareContext({ async: true });
    const env = (c && (c.env as EnvMap)) || {};
    if (Object.keys(env).length) {
      cachedEnv = env;
      return env;
    }
  } catch {
    /* ignore */
  }
  return getCfEnvSync();
}

/** D1 绑定（binding 名 DB）。未注入时抛出。 */
export function getCfDb(): D1Database {
  const db = getCfEnvSync().DB as D1Database | undefined;
  if (!db) {
    throw new Error('D1 绑定 DB 未注入：请确认 wrangler.jsonc 有 d1_databases(DB) 且用 opennextjs-cloudflare 构建');
  }
  return db;
}

/** KV 缓存命名空间（binding 名 CACHE）；未配置返回 undefined（缓存降级 isolate 内存）。 */
export function getCfKv(): CacheNs | undefined {
  const v = getCfEnvSync().CACHE;
  return (v as CacheNs | undefined) ?? undefined;
}

/** 读取一个 string 型 var（wrangler.jsonc [vars]）。 */
export function getCfVar(name: string): string | undefined {
  const v = getCfEnvSync()[name];
  return typeof v === 'string' ? v : undefined;
}
