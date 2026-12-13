/**
 * fetch-utils.ts（Workers 版）— 上游请求工具 + KV 缓存
 *
 * 对应原 src/lib/fetch-utils.ts。
 * 变更：
 *   - SSRF 校验改接 Workers 版 ssrf.ts（checkLiveUrlAllowed(url, allowPrivate)）；
 *   - 进程内 Map 缓存移除，getCache/setCache 由 kv-cache.ts 提供
 *     （L1 isolate 内存 + L2 KV，调用方需 await 并传入 KV 命名空间）；
 *   - AbortSignal.timeout / AbortSignal.any 在 Workers（nodejs_compat）中原生支持，保留。
 *
 * 缓存调用签名变化（调用方需同步适配）：
 *   旧：getCache<T>(key) / setCache(key, value, ttlMs)
 *   新：await getCache<T>(env, key) / await setCache(env, key, value, ttlMs)
 *   （env 即 wrangler 注入的 Env，含 CACHE 绑定）
 */

import { checkLiveUrlAllowed, checkUpstreamAllowed } from './ssrf';
import { getCache as kvGetCache, setCache as kvSetCache, bindCache as kvBindCache } from './kv-cache';

export interface FetchOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  /**
   * 安全跳转（默认开启）：禁用 fetch 的自动跟随，改为手动逐跳跟随，
   * 每一跳重新执行 SSRF 校验——否则公网 URL 可 302 跳转到内网地址绕过预检。
   */
  safeRedirects?: boolean;
  /**
   * 直播场景放行内网地址（自建 IPTV）。
   * 注意：Workers 出站平台策略仍禁止连接内网地址，此开关仅放宽 SSRF 字面量校验，
   * 实际访问内网会失败。
   */
  allowPrivate?: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECT_HOPS = 5;

export interface FetchResult {
  res: Response;
  /** 跟随重定向后的最终 URL（manual 模式下 res.url 不可靠，须自行跟踪）。
   *  解析 manifest 内的相对地址必须用它，否则分片路径会指向错误目录。 */
  finalUrl: string;
}

export interface SafeRedirectOptions {
  allowPrivate?: boolean;
  /**
   * 仅对「响应头等待」限时（直播流专用）：拿到响应头后立即清除计时器，
   * body 不再受限。超时触发即整链失败。
   */
  headerTimeoutMs?: number;
}

/**
 * 手动逐跳跟随重定向，每一跳重新执行 SSRF 校验。
 * 不能用 redirect:'follow'——预检之后 fetch 自动跟随的 3xx 可把请求
 * 带进内网/元数据地址，绕过对首跳的校验。
 */
export async function fetchWithSafeRedirects(
  url: string,
  init: Omit<RequestInit, 'redirect'> = {},
  options: SafeRedirectOptions = {},
): Promise<FetchResult> {
  const { allowPrivate = false, headerTimeoutMs } = options;
  let current = url;
  const controller = new AbortController();
  if (init.signal) {
    if (init.signal.aborted) controller.abort(init.signal.reason);
    else init.signal.addEventListener('abort', () => controller.abort(init.signal?.reason), { once: true });
  }
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const verdict = allowPrivate
      ? await checkLiveUrlAllowed(current)
      : await checkUpstreamAllowed(current);
    if (!verdict.ok) {
      throw new Error(`跳转目标被拒绝: ${verdict.reason}`);
    }
    const timer = headerTimeoutMs ? setTimeout(() => controller.abort(), headerTimeoutMs) : null;
    let res: Response;
    try {
      res = await fetch(current, { ...init, signal: controller.signal, redirect: 'manual' });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!REDIRECT_STATUSES.has(res.status)) return { res, finalUrl: current };
    const location = res.headers.get('location');
    if (!location) return { res, finalUrl: current };
    current = new URL(location, current).href;
  }
  throw new Error('重定向次数过多');
}

export async function fetchUpstream(url: string, options: FetchOptions = {}): Promise<Response> {
  return (await fetchUpstreamWithMeta(url, options)).res;
}

/** 同 fetchUpstream，额外返回重定向后的最终 URL */
export async function fetchUpstreamWithMeta(url: string, options: FetchOptions = {}): Promise<FetchResult> {
  const { timeoutMs = 8000, retries = 0, safeRedirects = true, allowPrivate = false, ...init } = options;
  // 外部 signal（调用方的总死线中断）与单次超时合并：任一触发即中断请求
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      if (!safeRedirects) {
        const res = await fetch(url, {
          ...init,
          signal,
          redirect: init.redirect ?? 'follow',
        });
        return { res, finalUrl: res.url || url };
      }
      // 手动逐跳跟随，每一跳重新过 SSRF 校验
      return await fetchWithSafeRedirects(url, { ...init, signal }, { allowPrivate });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('上游请求失败');
}

export async function fetchUpstreamJson<T = unknown>(url: string, options: FetchOptions = {}): Promise<T> {
  const res = await fetchUpstream(url, options);
  if (!res.ok) throw new Error(`上游请求失败: ${res.status}`);
  const data = (await res.json()) as T;
  return data;
}

/**
 * 缓存读写（KV 版，替代原进程内 Map）。
 * 重新导出以便调用方仍可从 fetch-utils 引入，保持 import 路径不变：
 *   旧：getCache<T>(key) / setCache(key, value, ttlMs)
 *   新：await getCache<T>(key) / await setCache(key, value, ttlMs)（需 await）
 * KV 命名空间由 bindCache(ns) 在每个 route 入口注入（模块级 holder）。
 */
export { kvGetCache as getCache, kvSetCache as setCache, kvBindCache as bindCache };
export type { CacheNs } from './cf-types';
