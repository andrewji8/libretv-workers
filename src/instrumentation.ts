/**
 * instrumentation.ts（Workers 版）
 *
 * 原实现在持续运行的生产 Node 服务里启动进程内 setInterval 调度器
 * （每四天北京时间 05:00 刷新资源目录）。Cloudflare Workers 无长驻进程，
 * 该定时任务改由独立的 Cron Trigger（cron-sync.ts）承担：
 *   - wrangler.toml [triggers] crons 每日触发；
 *   - checkCatalogSchedule 做 4 天锚点槽位判定，仅到期才刷新。
 *
 * 因此 Edge 运行时这里是无操作。保留本文件仅为兼容 Next.js 的
 * instrumentation 钩子约定（register 会在 edge/nodejs 构建期被调用）。
 */
export async function register() {
  // Workers：定时目录刷新由 Cron Trigger 负责，进程内不再启动调度器。
  // 若未来需要在 Edge 做启动期副作用，也只应在确认非构建期后执行。
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  // 无操作：catalog sync moved to cron-sync.ts.
}
