/**
 * web-crypto.ts — 替代 node:crypto
 *
 * 替换关系：
 *   crypto.createHash('sha256').update(x).digest('hex')  →  await sha256Hex(x)
 *   crypto.createHmac('sha256', k).update(p).digest('hex') →  await hmacSha256Hex(k, p)
 *   crypto.timingSafeEqual(a, b)                           →  timingSafeEqual(a, b)（同步）
 *   randomUUID from node:crypto                             →  randomUUID()（全局）
 *
 * 注意：sha256Hex / hmacSha256Hex 是 async，调用链需逐级 await。
 */

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return toHex(new Uint8Array(buf));
}

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return new Uint8Array(buf);
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return toHex(new Uint8Array(sig));
}

/**
 * 恒定时间比较（Web Crypto 版本）。
 * 不泄露长度信息：长度不等直接返回 false，否则逐字节异或。
 */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}

/** 生成 RFC 4122 UUID v4（Workers 全局可用） */
export function randomUUID(): string {
  return crypto.randomUUID();
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
