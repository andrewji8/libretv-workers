import { guardAdminRequest } from '@/lib/admin-guard';
import { getDb, getAdminEnv } from '@/lib/bindings';
import { handleSourceListRequest } from '@/lib/source-list-handler';

export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb(ctx);
  const adminEnv = getAdminEnv(ctx);
  const guarded = await guardAdminRequest(req, adminEnv);
  if (guarded) return guarded;
  return handleSourceListRequest(req, db);
}
