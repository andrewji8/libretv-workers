import { guardAdminRequest } from '@/lib/admin-guard';
import { getAdminEnv } from '@/lib/bindings';
import { GET as playlist } from '@/app/api/live/playlist/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 后台检测复用直播解析与 SSRF 校验，并先验证管理员密钥。 */
export async function GET(req: Request, ctx: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const denied = await guardAdminRequest(req, getAdminEnv(ctx));
  if (denied) return denied;
  return playlist(req, ctx);
}
