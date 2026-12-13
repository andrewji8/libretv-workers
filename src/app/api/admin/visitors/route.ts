import { NextResponse } from 'next/server';
import { guardAdminRequest } from '@/lib/admin-guard';
import { getDb, getAdminEnv } from '@/lib/bindings';
import { readVisitorStats } from '@/lib/visitor-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb(ctx);
  const adminEnv = getAdminEnv(ctx);
  const guarded = await guardAdminRequest(req, adminEnv);
  if (guarded) return guarded;
  try {
    return NextResponse.json(await readVisitorStats(db), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: '访问统计读取失败，请检查 D1 数据库' }, { status: 500 });
  }
}
