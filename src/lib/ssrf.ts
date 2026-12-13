/**
 * ssrf.ts（Workers 版）— 删除 node:dns/promises DNS 解析校验
 *
 * 对应原 src/lib/ssrf.ts。
 *
 * 变更说明：
 * - 原实现：字面量校验 + dns.lookup 解析后检查 IP 是否私网。
 * - Workers 版：
 *   - 保留 `isValidProxyUrl`（纯正则 + URL 解析，无 Node 依赖）；
 *   - 删除 `isBlockedByDNS`（无 node:dns）：
 *     Cloudflare Workers 的出站 fetch 平台级阻断 RFC1918 / 169.254/16 /
 *     链路本地 / CGNAT / 回环地址，DNS 重绑定（public DNS → 内网 IP）
 *     同样被出口策略拦截，等效或严于原 dns.lookup 校验；
 *   - `checkUpstreamAllowed` 退化为字面量校验（纯同步可 await）。
 *
 * 如需要保留 DNS 层二次校验（例如部署者不信任平台策略），
 * 可改为 DoH：fetch('https://cloudflare-dns.com/dns-query?name=' + host + '&type=A',
 *   { headers: { accept: 'application/dns-json' } })，+30~50ms 延迟。
 */

import { readVar } from './wrangler-env';

/** 去掉 URL.hostname 对 IPv6 附加的方括号（"[::1]" → "::1"） */
function stripBrackets(host: string): string {
  return host.trim().replace(/^\[+|\]+$/g, '');
}

/**
 * IPv4-mapped / IPv4-compatible IPv6 还原为点分十进制。
 * "::ffff:192.168.1.100" 与 "::ffff:c0a8:164" 都归一化为 "192.168.1.100"。
 */
function toIPv4(ip: string): string | null {
  const v = ip.replace(/^0:0:0:0:0:/i, '::');
  const dotted = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v);
  if (dotted) return dotted[1];
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(v);
  if (!hex) return null;
  const n = (((parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16)) >>> 0);
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].join('.');
}

/** 判断 IP 是否为私有/回环/链路本地/保留地址 */
export function isPrivateIP(ip: string): boolean {
  let v = stripBrackets(ip.trim());
  v = toIPv4(v) ?? v;
  if (/^(127\.|0\.0\.0\.0$|::1$|::$|fe80:|fc|fd)/i.test(v)) return true;
  if (v.startsWith('10.')) return true;
  if (v.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(v)) return true;
  if (v.startsWith('169.254.')) return true; // 链路本地（含云元数据 169.254.169.254）
  if (v.startsWith('100.64.')) return true; // CGNAT
  if (v.startsWith('192.0.0.')) return true; // 协议分配块
  return false;
}

const BLOCKED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);

/**
 * URL 字面量校验：协议白名单 + 主机名/字面量 IP 黑名单。
 * 纯 JS 实现，无 Node 依赖，原样保留。
 */
export function isValidProxyUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = stripBrackets(parsed.hostname);
    if (BLOCKED_HOSTNAMES.has(host)) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
      if (isPrivateIP(host)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type UpstreamVerdict = { ok: true } | { ok: false; reason: string };

/**
 * 出网请求的统一校验入口（Workers 版）。
 *
 * 字面量校验拦截所有内网 IP 字面量与 localhost；
 * 域名类重绑定攻击由 Cloudflare 出口策略在连接建立前拦截
 * （fetch 对解析出的私网/保留 IP 拒绝建连）。
 */
export async function checkUpstreamAllowed(urlString: string): Promise<UpstreamVerdict> {
  if (!isValidProxyUrl(urlString)) {
    return { ok: false, reason: '目标地址不在允许范围内（仅支持公网 http/https）' };
  }
  return { ok: true };
}

/**
 * 直播源校验（LIVE_ALLOW_PRIVATE=1 时放行内网自建 IPTV）。
 * Workers 版：开关改读 wrangler vars holder（readVar，回退 process.env）。
 * 注意：即便校验放行，Cloudflare 出站 socket 层仍会拦截 RFC1918 地址，
 * 因此该开关在纯 Workers 部署中实际无效；保留以维持调用链与本地 Node 开发行为一致。
 */
/**
 * 直播源校验（LIVE_ALLOW_PRIVATE=1 时放行内网自建 IPTV）。
 * 与原版语义一致：单参，开关从环境变量读取。
 * Workers 下改读 wrangler vars holder（readVar，回退 process.env），
 * 因此调用方只需先 bindVars(ctx)（initBindings）即可，无需显式传 allowPrivate。
 * 注意：即便校验放行，Cloudflare 出站 socket 层仍会拦截 RFC1918 地址，
 * 故该开关在纯 Workers 部署中实际无效，仅维持调用链与本地 Node 开发行为一致。
 */
export async function checkLiveUrlAllowed(urlString: string): Promise<UpstreamVerdict> {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: '直播地址仅支持 http/https 协议' };
    }
  } catch {
    return { ok: false, reason: '无效的直播地址' };
  }
  if (readVar('LIVE_ALLOW_PRIVATE') === '1') return { ok: true };
  return checkUpstreamAllowed(urlString);
}

