/**
 * d1.ts — D1 数据库访问层（替代 node:fs/promises 文件存储）
 *
 * 对应原 site-config.ts / source-presets.ts / visitor-store.ts 中的文件读写。
 * D1Database 为 cf-types.ts 声明的结构类型（ambient 全局）。
 * 本地开发可用 miniflare 的 D1 兼容层；生产由 Cloudflare 注入 DB 绑定。
 *
 * 注意：D1 参数一律使用「位置占位 ?」+ 顺序绑定 bind(v1, v2, ...)，
 * 不使用命名参数（:name + bind({...})）——后者在当前 workerd 下会报
 * D1_TYPE_ERROR: Type 'object' not supported。
 */

// ── 站点配置（site_config 单行表）───────────────────────────────────────────

export async function readConfigRaw(db: D1Database): Promise<{ data: string; revision: number } | null> {
  const row = await db
    .prepare('SELECT data, revision FROM site_config WHERE id = 1')
    .first<{ data: string; revision: number }>();
  return row;
}

/**
 * 乐观锁写入：仅当 revision 匹配时才写入，否则返回 false（调用方返回 409）。
 */
export async function writeConfigRaw(
  db: D1Database,
  data: string,
  expectedRevision: number,
): Promise<boolean> {
  const nextRevision = expectedRevision + 1;
  const result = await db
    .prepare(
      `UPDATE site_config SET data = ?, revision = ?, updated_at = datetime('now')
       WHERE id = 1 AND revision = ?`,
    )
    .bind(data, nextRevision, expectedRevision)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

// ── 源快照（source_presets 单行表）──────────────────────────────────────────

export async function readPresetsRaw(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare('SELECT data FROM source_presets WHERE id = 1')
    .first<{ data: string }>();
  return row?.data ?? null;
}

export async function writePresetsRaw(db: D1Database, data: string, syncedAt: string, catalogSource: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO source_presets (id, data, synced_at, catalog_source)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = ?, synced_at = ?, catalog_source = ?`,
    )
    .bind(data, syncedAt, catalogSource, data, syncedAt, catalogSource)
    .run();
}

// ── 同步报告（保留最近 30 天）───────────────────────────────────────────────

export async function writeSyncReportRaw(db: D1Database, data: string, executedAt: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO source_sync_report (id, data, executed_at)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = ?, executed_at = ?`,
    )
    .bind(data, executedAt, data, executedAt)
    .run();
}

export async function readSyncReportRaw(db: D1Database): Promise<{ data: string; executed_at: string } | null> {
  const row = await db
    .prepare('SELECT data, executed_at FROM source_sync_report WHERE id = 1')
    .first<{ data: string; executed_at: string }>();
  return row ?? null;
}

// ── 访客统计（visitor_events）──────────────────────────────────────────────

/**
 * 记录一次访问：
 * - 同一 (ukey_hash, day) 只写一次（UNIQUE 约束 + INSERT OR IGNORE）
 * - 返回是否为新增访客（true）或回访（false）
 */
export async function recordVisitRaw(
  db: D1Database,
  ukeyHash: string,
  day: string,
): Promise<{ isNew: boolean }> {
  const result = await db
    .prepare(`INSERT OR IGNORE INTO visitor_events (ukey_hash, day) VALUES (?, ?)`)
    .bind(ukeyHash, day)
    .run();
  // meta.changes > 0 表示新插入；0 表示已存在（当日已访问）
  const isNew = (result.meta.changes ?? 0) > 0;
  return { isNew };
}

/**
 * 查询历史统计：
 * - 总访客数（不同 ukey_hash）
 * - 今日新增 / 活跃 / 回访
 * - 近 30 天按日统计
 */
export interface VisitorStatsResult {
  totalVisitors: number;
  todayNew: number;
  todayActive: number;
  todayReturning: number;
  last30Days: Array<{ day: string; newVisitors: number; activeVisitors: number; returningVisitors: number }>;
}

export async function readVisitorStatsRaw(
  db: D1Database,
  today: string,
): Promise<VisitorStatsResult> {
  // 总访客数
  const totalRow = await db
    .prepare('SELECT COUNT(DISTINCT ukey_hash) AS c FROM visitor_events')
    .first<{ c: number }>();
  const totalVisitors = totalRow?.c ?? 0;

  // 今日活跃访客数（按日）
  const todayRow = await db
    .prepare('SELECT COUNT(DISTINCT ukey_hash) AS c FROM visitor_events WHERE day = ?')
    .bind(today)
    .first<{ c: number }>();
  const todayActive = todayRow?.c ?? 0;

  // 今日新增：ukey_hash 当日为首次出现（first_seen 语义）
  const newTodayRaw = await db
    .prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT ukey_hash
         FROM visitor_events
         HAVING MIN(day) = ?
       )`,
    )
    .bind(today)
    .first<{ c: number }>();
  const todayNew = newTodayRaw?.c ?? 0;
  const todayReturning = Math.max(todayActive - todayNew, 0);

  // 近 30 天按日
  const days = await db
    .prepare(
      `SELECT day,
              COUNT(DISTINCT ukey_hash) AS active
       FROM visitor_events
       WHERE day >= date(?, '-29 days')
       GROUP BY day
       ORDER BY day ASC`,
    )
    .bind(today)
    .all<{ day: string; active: number }>();

  const last30Days = (days.results ?? []).map((r) => ({
    day: r.day,
    newVisitors: 0, // 后续可补充：需要单独计算 first_day
    activeVisitors: r.active,
    returningVisitors: 0,
  }));

  return { totalVisitors, todayNew, todayActive, todayReturning, last30Days };
}

// ── 源健康度（source_health）───────────────────────────────────────────────

export interface SourceHealthRow {
  source_key: string;
  last_success_at: string;
  consecutive_failures: number;
  disabled_until: string | null;
}

export async function getSourceHealthRaw(db: D1Database, sourceKey: string): Promise<SourceHealthRow | null> {
  const row = await db
    .prepare('SELECT source_key, last_success_at, consecutive_failures, disabled_until FROM source_health WHERE source_key = ?')
    .bind(sourceKey)
    .first<SourceHealthRow>();
  return row;
}

/** 记录一次搜索成功，重置连续失败计数 */
export async function markSourceSuccessRaw(db: D1Database, sourceKey: string, nowIso: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO source_health (source_key, last_success_at, consecutive_failures, disabled_until, updated_at)
       VALUES (?, ?, 0, NULL, ?)
       ON CONFLICT(source_key) DO UPDATE SET
         last_success_at = ?,
         consecutive_failures = 0,
         disabled_until = NULL,
         updated_at = ?`,
    )
    .bind(sourceKey, nowIso, nowIso, nowIso, nowIso)
    .run();
}

/**
 * 记录一次搜索失败，自动阶梯停用：
 * 1 次 → 禁用 30 分钟
 * 3 次 → 禁用 24 小时
 * 7 次 → 长期停用（disabled_until = NULL）
 */
export async function markSourceFailureRaw(db: D1Database, sourceKey: string, nowIso: string): Promise<void> {
  const existing = await getSourceHealthRaw(db, sourceKey);
  const failures = (existing?.consecutive_failures ?? 0) + 1;
  let disabledUntil: string;
  if (failures >= 7) {
    disabledUntil = 'forever';
  } else if (failures >= 3) {
    disabledUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  } else if (failures >= 1) {
    disabledUntil = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  } else {
    disabledUntil = '';
  }
  await db
    .prepare(
      `INSERT INTO source_health (source_key, last_success_at, consecutive_failures, disabled_until, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source_key) DO UPDATE SET
         consecutive_failures = ?,
         disabled_until = ?,
         updated_at = ?`,
    )
    .bind(sourceKey, nowIso, failures, disabledUntil, nowIso, failures, disabledUntil, nowIso)
    .run();
}
