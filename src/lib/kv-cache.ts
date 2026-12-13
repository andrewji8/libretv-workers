/**
 * kv-cache.ts（Workers 版）— 替代 fetch-utils.ts 的进程内 Map 缓存
 *
 * 原实现：`const cache = new Map<string, { value, expiresAt }>()`，进程内共享，TTL 语义。
 * Workers 无跨调用共享内存，改为两级缓存：
 *   L1：Worker isolate 内 Map（同一 isolate 复用，毫秒级，覆盖同批并发请求）
 *   L2：KV namespace（跨 isolate 共享，TTL 由 expirationTtl 保证，~50ms）
 *
 * 设计：模块级 holder（bindCache）+ 原签名（现在 async）。
 *   - 每个需要缓存的 route handler 入口先 `bindCache(getKv(ctx))`；
 *   - 纯 JS lib 模块（douban / bangumi / douban-weekly / spider-bridge / 各 API route）
 *     沿用 `await getCache(key)` / `await setCache(key, value, ttlMs)`，无需感知 KV 绑定；
 *   - 未 bind（holder = undefined）时退化为纯 L1 isolate 内存缓存，行为正确只是不跨 isolate。
 *
 * 关键约束：Cloudflare KV 的 key 上限为 512 字节（UTF-8）。搜索缓存 key 由
 * 「关键词 + 全部源 URL 拼接」构成，多源时轻松超过 512 字节，直接 `get/put` 会 414。
 * 因此写入/读取前统一 normalizeKey：超过上限则取 SHA-256 摘要（64 字节）作为
 * L1 与 L2 共用的逻辑 key，调用方无需感知。
 *
 * 调用方相对原代码唯一变化：加 `await`。
 */

import type { CacheNs } from './cf-types';
import { sha256Hex } from './web-crypto';

/** isolate 级 L1 缓存：跨 isolate 不复用，但同一次突发内的并发请求可命中 */
const l1 = new Map<string, { value: unknown; expiresAt: number }>();
const L1_MAX = 500;

/** Cloudflare KV key 的 UTF-8 字节上限 */
const KV_KEY_MAX_BYTES = 512;

/** L2 KV namespace；由 route 入口通过 bindCache 注入，默认 undefined（仅 L1） */
let boundNs: CacheNs | undefined = undefined;

/** 在每个 route handler 入口调用一次，绑定该请求可用的 KV 命名空间（可为 undefined）。 */
export function bindCache(ns: CacheNs | undefined): void {
  boundNs = ns;
}

function utf8ByteLength(key: string): number {
  return new TextEncoder().encode(key).length;
}

/**
 * 归一化缓存 key：UTF-8 字节数超过 KV 上限时取 SHA-256 摘要。
 * L1 与 L2 必须用同一个归一化 key，否则两级缓存无法互通。
 */
async function normalizeKey(key: string): Promise<string> {
  return utf8ByteLength(key) > KV_KEY_MAX_BYTES ? sha256Hex(key) : key;
}

function kv(key: string): Promise<string | null> {
  if (!boundNs) return Promise.resolve(null);
  try {
    return boundNs.get(key, 'text');
  } catch {
    return Promise.resolve(null);
  }
}

/** 读取缓存（async 版 getCache，签名同原但需 await）。 */
export async function getCache<T>(key: string): Promise<T | undefined> {
  const k = await normalizeKey(key);
  // L1
  const entry = l1.get(k);
  if (entry) {
    if (Date.now() <= entry.expiresAt) return entry.value as T;
    l1.delete(k);
  }
  // L2
  const raw = await kv(k);
  if (!raw) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  l1.set(k, { value, expiresAt: Date.now() + 60_000 }); // L1 短 TTL，权威过期交给 L2
  return value as T;
}

/** 写入缓存（async 版 setCache，签名同原但需 await，ttlMs 单位毫秒）。 */
export async function setCache(key: string, value: unknown, ttlMs: number): Promise<void> {
  const k = await normalizeKey(key);
  // L1：防膨胀策略沿用原实现
  if (l1.size > L1_MAX) {
    const now = Date.now();
    for (const [lk, lv] of l1) {
      if (now > lv.expiresAt) l1.delete(lk);
    }
    if (l1.size > L1_MAX) l1.clear();
  }
  l1.set(k, { value, expiresAt: Date.now() + ttlMs });
  // L2：expirationTtl 最小 60 秒（KV 限制），不足 60s 的 TTL 只写 L1
  if (boundNs && ttlMs >= 60_000) {
    try {
      await boundNs.put(k, JSON.stringify(value), { expirationTtl: Math.ceil(ttlMs / 1000) });
    } catch {
      // KV 写入失败不阻塞请求，L1 仍有效
    }
  }
}
