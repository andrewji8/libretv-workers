/**
 * admin-guard.ts（Workers 版）— 管理密钥 Bearer 校验
 *
 * 对应原 src/lib/admin-guard.ts。
 * 变更：node:crypto createHash/timingSafeEqual → Web Crypto + 恒定时间比较。
 * 注意：改为 async（SubtleCrypto 异步），调用方需 await guardAdminRequest(req, env)。
 */

import { NextResponse } from 'next/server';
import { sha256Bytes, timingSafeEqual } from './web-crypto';

/** 管理鉴权独立于访客密码、Cookie 和免密码开关，每次请求都必须携带密钥。 */
export async function guardAdminRequest(req: Request, env: { ADMIN_KEY?: string }): Promise<NextResponse | null> {
  const secret = env.ADMIN_KEY;
  if (!secret) {
    return NextResponse.json({ error: '服务器未配置 ADMIN_KEY，管理功能不可用' }, { status: 503 });
  }
  const header = req.headers.get('authorization') || '';
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  if (!match) {
    return NextResponse.json({ error: '管理密钥无效' }, { status: 401 });
  }
  // 比较双方 SHA-256 摘要（等价原实现，避免明文密钥参与时序侧信道）
  const [a, b] = await Promise.all([sha256Bytes(match[1]), sha256Bytes(secret)]);
  if (!timingSafeEqual(a, b)) {
    return NextResponse.json({ error: '管理密钥无效' }, { status: 401 });
  }
  return null;
}
