/**
 * bindings.ts — Cloudflare 绑定访问层（OpenNext for Cloudflare 模型）
 *
 * 与已下架的 next-on-workers 不同：OpenNext 把 Next.js 跑在 workerd（nodejs_compat），
 * wrangler 的绑定（vars / DB / CACHE）不在 route handler 的第二参数 ctx 上，
 * 而是由 worker 入口设置全局 context，经 cf-context.ts（getCloudflareContext）读取。
 *
 * 为保持 ~20 个路由调用点不变，这里保留相同的函数签名（context 参数接受但不再使用，
 * 一律改从全局 context 取值）：
 *   initBindings(ctx)          → 绑定 vars holder + KV holder（每请求一次，幂等）
 *   getDb(ctx) / getKv(ctx)   → 从全局 context 取 D1 / KV
 *   getVar(ctx, k) / getSpiderCtx(ctx) / getAdminEnv(ctx)
 *
 * 注意：route handler 现在 `export const runtime = 'nodejs'`（workerd）。
 */

import type { CacheNs, D1Database, SpiderCtx } from './cf-types';
import { getCfEnvSync, getCfDb, getCfKv, getCfVar } from './cf-context';
import { bindCache } from './kv-cache';
import { bindVars } from './wrangler-env';

export interface RouteContext {
  params?: Promise<Record<string, string | string[] | undefined>>;
  [key: string]: unknown;
}

function stringVarsOf(env: Record<string, unknown>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * 一次性绑定 vars 与 KV 命名空间（模块级 holder）。
 * 每个需要深层 lib（env-* / 缓存 / drpy）的 route handler 入口调用一次。
 * 纯 D1 只读路由可跳过（readVar / getCache 会直接走全局 context）。
 */
export function initBindings(context?: RouteContext | unknown): void {
  void context; // OpenNext 模型下 context 不再携带绑定，仅为调用点兼容
  const env = getCfEnvSync();
  bindVars(stringVarsOf(env));
  bindCache(getCfKv());
}

/** D1 数据库绑定（binding 名 DB，见 wrangler.jsonc） */
export function getDb(_context?: unknown): D1Database {
  return getCfDb();
}

/** KV 缓存命名空间（binding 名 CACHE；未配置时返回 undefined，缓存降级 isolate 内存） */
export function getKv(_context?: unknown): CacheNs | undefined {
  return getCfKv();
}

/** 读取一个 string 型 var（wrangler.jsonc [vars]），如 ADMIN_KEY / DRPY_ENABLED */
export function getVar(_context: unknown, name: string): string | undefined {
  return getCfVar(name);
}

/** 组装 spider-bridge 需要的运行时上下文（DRPY_* 来自 vars；纯点播缺省） */
export function getSpiderCtx(context: unknown): SpiderCtx {
  return {
    DRPY_ENABLED: getVar(context, 'DRPY_ENABLED'),
    DRPY_BASE_URL: getVar(context, 'DRPY_BASE_URL'),
    DRPY_API_KEY: getVar(context, 'DRPY_API_KEY'),
    DRPY_MODULES: getVar(context, 'DRPY_MODULES'),
  };
}

/** 组装 admin-guard 需要的 env 形状 */
export function getAdminEnv(context: unknown): { ADMIN_KEY?: string } {
  return { ADMIN_KEY: getVar(context, 'ADMIN_KEY') };
}
