/**
 * cron-sync.ts — Cloudflare Cron Triggers 处理器（named export）
 *
 * 对应原 instrumentation.ts 中的 startCatalogScheduler（进程内 setInterval）。
 * 由 wrangler.toml 顶层 [triggers] crons 每天触发；worker-entry.ts 把它
 * re-export 为模块级 scheduled，与 Next.js（HTTP）共享同一 bundle（单入口）。
 * 槽位判定：4 天锚点到期才刷新，进度全走 D1；重启/漏跑后下次触发自动补执行。
 *
 * 类型说明：独立编译（非 wrangler 构建）时无 Workers 全局类型，
 * 这里用最小结构声明 ScheduledEvent / CronContext；生产由 wrangler 注入同形对象。
 */

import { checkCatalogSchedule, type CronEnv } from './src/lib/source-catalog-sync';

/** Workers Cron Triggers 事件（最小结构） */
interface ScheduledEvent {
  time: string;
  cron: string;
}

/** Workers 事件上下文（最小结构） */
interface CronContext {
  waitUntil(promise: Promise<unknown>): void;
}

export async function scheduled(event: ScheduledEvent, env: CronEnv, ctx: CronContext) {
  console.info(`[libraryTV-cron] 触发: ${event.cron} @ ${event.time}`);
  try {
    const ran = await checkCatalogSchedule(env);
    ctx.waitUntil(
      ran
        ? Promise.resolve()
        : Promise.resolve().then(() => console.info('[libraryTV-cron] 槽位未到期，跳过')),
    );
    return { status: 'ok' as const, ran };
  } catch (error) {
    // 全部失败时 refreshSourceCatalog 抛错但已写入报告并保留旧快照，
    // 与原版"停机补跑"一致：下一次 Cron 触发自动补执行。
    console.error('[libraryTV-cron] 资源目录刷新失败：', error);
    ctx.waitUntil(Promise.resolve());
    return { status: 'failed' as const, error: error instanceof Error ? error.message : String(error) };
  }
}
