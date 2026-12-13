/**
 * auth.ts（Workers 版）— 替代 node:crypto 会话鉴权
 *
 * 对应原 src/lib/auth.ts。
 * 变更：
 *   crypto.createHash/createHmac/timingSafeEqual → Web Crypto（web-crypto.ts）
 *   Buffer.from(sig) → Uint8Array
 *   内存 Map 限流 → KV（rate-limit: 前缀，TTL = 窗口）；无 KV 时退化为每 isolate 独立 Map
 *
 * 注意：signSession/verifySession 改为 async（hmac 需 SubtleCrypto 异步签名）。
 * 调用方（auth route 等）需 await。
 */

import { hmacSha256Hex, sha256Hex, timingSafeEqual } from './web-crypto';

export const SESSION_COOKIE = 'ltv_session';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 天

// —— 环境变量（Workers 中由 bindings 注入，见 wrangler.toml [vars]）——
interface Env {
  PASSWORD?: string;
  PROXY_SECRET?: string;
}

function getSecret(env: Env): string | Promise<string> {
  if (env.PROXY_SECRET) return env.PROXY_SECRET;
  return sha256Hex((env.PASSWORD || '') + ':libretv::session-salt');
}

async function hmac(env: Env, payload: string): Promise<string> {
  const secret = await getSecret(env);
  return hmacSha256Hex(secret, payload);
}

/** 生成签名会话 token：`<expiresAtMs>.<hmac>` */
export async function signSession(env: Env): Promise<{ token: string; expiresAt: number }> {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = String(expiresAt);
  const sig = await hmac(env, payload);
  return { token: `${payload}.${sig}`, expiresAt };
}

/** 校验会话 token 的签名与有效期 */
export async function verifySession(env: Env, token: string | undefined | null): Promise<boolean> {
  if (!token) return false;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = await hmac(env, payload);
  const a = hexToBytes(sig);
  const b = hexToBytes(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const expiresAt = parseInt(payload, 10);
  if (!Number.isFinite(expiresAt)) return false;
  return Date.now() < expiresAt;
}

/** 从请求 Cookie 中解析会话 */
export async function sessionFromCookieHeader(env: Env, cookieHeader: string | null): Promise<boolean> {
  if (!cookieHeader) return false;
  const cookies = cookieHeader.split(';');
  for (const c of cookies) {
    const eq = c.indexOf('=');
    if (eq === -1) continue;
    const name = c.slice(0, eq).trim();
    if (name === SESSION_COOKIE) {
      return verifySession(env, decodeURIComponent(c.slice(eq + 1).trim()));
    }
  }
  return false;
}

/** 恒定时间比较密码（比较 sha256 摘要避免长度泄漏） */
export async function checkPassword(env: Env, input: string): Promise<boolean> {
  const password = env.PASSWORD || '';
  if (!password) return false;
  const a = await sha256Hex(input);
  const b = await sha256Hex(password);
  return timingSafeEqual(hexToBytes(a), hexToBytes(b));
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// —— 登录速率限制（KV 版，替代进程内 Map）——

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 10 * 60 * 1000;

/**
 * 限流：KV 计数器（键 rate-limit:{ip}，TTL = 窗口）。
 * 无 KV 绑定（本地测试）时退化为 isolate 内 Map（单 isolate 足够，
 * 与原单实例部署语义一致；多 isolate 时精度略降，可接受）。
 */
const fallbackMap = new Map<string, { count: number; resetAt: number }>();

export async function checkRateLimit(
  ns: { CACHE?: { get(k: string, type?: string): Promise<string | null>; put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void> } } | undefined,
  ip: string,
): Promise<boolean> {
  const now = Date.now();
  if (ns?.CACHE) {
    try {
      const key = `rate-limit:${ip}`;
      const raw = await ns.CACHE.get(key, 'text');
      const entry = raw ? JSON.parse(raw) : null;
      if (!entry || now > entry.resetAt) {
        await ns.CACHE.put(key, JSON.stringify({ count: 1, resetAt: now + WINDOW_MS }), {
          expirationTtl: Math.ceil(WINDOW_MS / 1000),
        });
        return true;
      }
      if (entry.count >= MAX_ATTEMPTS) return false;
      entry.count += 1;
      await ns.CACHE.put(key, JSON.stringify(entry), { expirationTtl: Math.ceil((entry.resetAt - now) / 1000) });
      return true;
    } catch {
      // KV 失败降级到内存
    }
  }
  const entry = fallbackMap.get(ip);
  if (!entry || now > entry.resetAt) {
    fallbackMap.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_ATTEMPTS) return false;
  entry.count += 1;
  return true;
}

export function clearRateLimit(
  ns: { CACHE?: { delete(k: string): Promise<void> } } | undefined,
  ip: string,
): void {
  void ns?.CACHE?.delete?.(`rate-limit:${ip}`);
  fallbackMap.delete(ip);
}
