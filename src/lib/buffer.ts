/**
 * buffer.ts（Workers 版）— 替代 Node Buffer 常用方法
 *
 * 提供：
 *   toBase64Url(text)              ← Buffer.from(text).toString('base64url')
 *   fromBase64Url(s)              ← Buffer.from(s, 'base64url').toString('utf8')
 *   utf8ByteLength(text)          ← Buffer.byteLength(text)
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 字符串 → base64url（无 padding，URL 安全） */
export function toBase64Url(value: string): string {
  const b64 = btoa(encoder.encode(value).reduce((acc, b) => acc + String.fromCharCode(b), ''));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url → 字符串（utf8）。校验失败时抛错，与原 Buffer 行为一致。 */
export function fromBase64Url(value: string): string {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  try {
    return decoder.decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)));
  } catch {
    throw new Error('无效的 base64url 编码');
  }
}

/** UTF-8 字节长度（替代 Buffer.byteLength） */
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}
