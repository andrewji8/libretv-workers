/**
 * worker-entry.ts — 单入口 Worker 的自定义 main（OpenNext for Cloudflare）
 *
 * Cloudflare 约定：同一模块里，fetch 处理 HTTP、scheduled 处理 cron。
 * 这里把二者合进一个 bundle：
 *   - fetch：委托给 OpenNext 构建产物（.open-next/worker.js）；
 *   - scheduled：委托给 cron-sync.ts（资源目录 4 天锚点刷新）。
 *
 * wrangler.jsonc 保持顶层单 Worker（main = "worker-entry.ts"）+ 顶层 triggers.crons，
 * 兼容性风险最低；代价仅是 cron 与 HTTP 日志不隔离（wrangler tail 可按事件类型过滤）。
 */

import OpenNextWorker from './.open-next/worker.js';
import { scheduled as catalogScheduled } from './cron-sync';

export default OpenNextWorker;
export { catalogScheduled as scheduled };
