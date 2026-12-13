import { NextResponse } from 'next/server';
import { guardAdminRequest } from '@/lib/admin-guard';
import { getDb, getAdminEnv } from '@/lib/bindings';
import { readSourceCatalog, saveSourceCatalog } from '@/lib/source-catalog-store';
import type { SourceCatalog } from '@/lib/source-catalog-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb(ctx);
  const adminEnv = getAdminEnv(ctx);
  const guarded = await guardAdminRequest(req, adminEnv);
  if (guarded) return guarded;
  try {
    return NextResponse.json(await readSourceCatalog(db), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: '私有资源目录读取失败，请检查 D1 数据库' }, { status: 500 });
  }
}

/**
 * 写入私有资源目录定义（D1 catalog_defs 表）。
 * Cron Worker 依赖本表刷新资源目录；原实现为仓库内置 tvbox-catalog.json，
 * Workers 无文件系统，改为管理接口写入 D1。
 */
export async function PUT(req: Request, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb(ctx);
  const adminEnv = getAdminEnv(ctx);
  const guarded = await guardAdminRequest(req, adminEnv);
  if (guarded) return guarded;
  try {
    const value = JSON.parse(await req.text()) as SourceCatalog;
    await saveSourceCatalog(db, value);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '资源目录写入失败' }, { status: 400 });
  }
}
