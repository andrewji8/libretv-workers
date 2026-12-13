/**
 * visitor-store.ts（Workers 版）— 替代 visitor-events.jsonl 追加写文件
 *
 * 对应原 src/lib/visitor-store.ts。
 * 去重语义与原实现等价：同一 ukey_hash 当天只计一次。
 * D1 UNIQUE(ukey_hash, day) + INSERT OR IGNORE 保证跨 Worker 实例正确去重
 * （原实现仅单实例进程内去重，多副本部署会重复计数——Workers 版更正确）。
 */

import { sha256Hex } from './web-crypto';
import { recordVisitRaw, readVisitorStatsRaw } from './d1';
import { visitorDay, type VisitorDayStats, type VisitorStats } from './visitor-types';

/**
 * 记录一次访问。
 * @param ukey 浏览器 localStorage 的随机 UUID
 * @returns true = 当日首次出现（新增或回访均写入），false = 当日已记录
 */
export async function recordVisit(db: D1Database, ukey: string, now = new Date()): Promise<void> {
  const hash = await sha256Hex(ukey.toLowerCase());
  const day = visitorDay(now);
  await recordVisitRaw(db, hash, day);
}

/** 统计接口（/api/admin/visitors 使用） */
export async function readVisitorStats(db: D1Database, now = new Date()): Promise<VisitorStats> {
  const today = visitorDay(now);
  const result = await readVisitorStatsRaw(db, today);
  const daily = (date: string): VisitorDayStats => {
    const row = result.last30Days.find((r) => r.day === date);
    return {
      date,
      newVisitors: row?.newVisitors ?? 0,
      activeVisitors: row?.activeVisitors ?? 0,
      returningVisitors: row?.returningVisitors ?? 0,
    };
  };
  return {
    timezone: 'Asia/Shanghai',
    totalVisitors: result.totalVisitors,
    today: daily(today),
    days: result.last30Days.map((r) => ({
      date: r.day,
      newVisitors: r.newVisitors,
      activeVisitors: r.activeVisitors,
      returningVisitors: r.returningVisitors,
    })),
  };
}
