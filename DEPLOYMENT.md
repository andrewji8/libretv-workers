# MQTV → Cloudflare Workers 部署说明（纯点播 + 管理后台 + 推荐）

本目录 `mqtv-workers/` 是 MQTV 面向 Cloudflare Workers 的重构版本，覆盖**纯点播 + 管理后台 + 首页推荐**子集。
直播流代理（`/api/live/stream`，无界长连接）与 drpyS 引擎（独立 Node 进程）**不在范围内**，仍由独立 Node 容器承接，二者可通过反向代理与 Worker 共存。

已部署并冒烟通过：`/`（200）、`/api/health`（`{"ok":true}`）、`/api/status`（D1 读回站点配置）。

> 构建器：原 `@cloudflare/next-on-workers` 已被官方下架，本目录改用 Cloudflare 官方继任者
> **OpenNext for Cloudflare**（`@opennextjs/cloudflare`）。它把 Next.js 跑在 workerd（nodejs_compat），
> Cloudflare 绑定经 `getCloudflareContext()` 暴露（而非 next-on-workers 的 route `ctx` 第二参），
> 故 25 条路由统一 `runtime='nodejs'`。详见下「模块替换对照表」最后一行。

---

## 一、模块替换对照表

| 原实现（Node） | Workers 替代 | 文件 |
| --- | --- | --- |
| `node:fs/promises` 文件存储（site-config / source-presets / visitor-events / tvbox-catalog） | D1 单行表 + 乐观锁 + `UNIQUE(ukey_hash,day)` | `src/lib/d1.ts`、`site-config.ts`、`source-presets.ts`、`visitor-store.ts`、`source-catalog-store.ts` |
| 进程内 Map TTL 缓存 | L1 isolate 内存 + L2 KV（`bindCache` holder，原签名 + `await`） | `src/lib/kv-cache.ts`、`fetch-utils.ts` |
| `node:crypto`（hash/hmac/timingSafe/randomUUID） | Web Crypto（`crypto.subtle` + 恒定时间比较） | `src/lib/web-crypto.ts`、`auth.ts`、`admin-guard.ts` |
| `Buffer` base64url / byteLength | `btoa`/`atob` + `TextEncoder` | `src/lib/buffer.ts` |
| `node:zlib` gunzipSync（EPG） | `DecompressionStream`（async） | `src/lib/xmltv.ts` |
| `node:dns` SSRF 预检 | 删除（Workers 出口策略 socket 层拦截私网 IP） | `src/lib/ssrf.ts` |
| 进程内 `setInterval` 目录调度 | Cron Trigger（顶层 `triggers.crons`，单入口共享 bundle）+ 4 天锚点槽位判定 | `worker-entry.ts`、`cron-sync.ts`、`source-catalog-sync.ts` |
| wrangler `[vars]` 读取 + 绑定（OpenNext 下不在 route `ctx`，而在全局 context） | `getCloudflareContext().env`（cf-context holder，route 入口 `initBindings`） | `src/lib/cf-context.ts`、`bindings.ts`、`wrangler-env.ts` |

运行时绑定类型来自 `src/lib/cf-types.ts`（结构声明，无需 `@cloudflare/workers-types` 参与编译）。

---

## 二、部署步骤（已按 andrewji8 账户执行过一遍）

### 1. 前置
```bash
cd mqtv-workers
npm install            # 依赖（含 @opennextjs/cloudflare、@opennextjs/core、wrangler）
```

### 2. 创建 D1 与 KV（克隆后必须在你自己的账户下创建，并回填 wrangler.jsonc 的占位符）
```bash
npx wrangler kv namespace create mqtv-cache    # → 输出形如 {binding: CACHE, id: <你的KV id>}，回填 kv_namespaces[0].id
npx wrangler d1 create mqtv                     # → 输出形如 {database_id: <你的D1 id>}，回填 d1_databases[0].database_id
npx wrangler d1 migrations apply mqtv --remote  # 建 5 表 + 索引（migrations/0001_init.sql）
```

### 3. 配置 vars / secrets
非敏感项已在 `wrangler.jsonc` 的 `[vars]`；敏感项用 secret：
```bash
npx wrangler secret put ADMIN_KEY      # 管理后台 Bearer 密钥（必填）
npx wrangler secret put PROXY_SECRET   # 会话/代理签名
```
> 纯点播保持 `DRPY_ENABLED=0`（默认），drpy 源自动返回 400，不影响 CMS/T4 源。

### 4. 构建 + 部署
```bash
npx opennextjs-cloudflare build     # 生成 .open-next/
npx wrangler deploy                 # 打包 worker-entry.ts + .open-next + cron-sync.ts，注册 cron
```
（`package.json` 的 `deploy` 脚本 = `opennextjs-cloudflare build && opennextjs-cloudflare deploy`。）

本地调试：`npx wrangler dev`（Miniflare 模拟 D1/KV；`wrangler dev --test-scheduled` 手动触发一次 cron 验证刷新链路）。

### 5. 定时目录刷新
`wrangler.jsonc` 顶层 `triggers.crons = ["0 21 * * *"]`（UTC 21:00 ≈ 北京 05:00）触发
`worker-entry.ts` 的 `scheduled` 导出（委托 `cron-sync.ts`）；入口做 4 天锚点槽位判定
（`2026-10-09 05:00` 起每 4 天），到期才刷新，漏跑/重启后下一触发自动补执行（幂等，D1 记录 lastAttempt）。

---

## 三、数据初始化

- 首次无 `site_config` 时按 `[vars]` 的 `DEFAULT_*` 初始化（等价原文件 ENOENT 分支）。
  D1 迁移种子行 `data='{}'` 在 `readSiteConfig` 里当作「尚未配置」哨兵（走 env 初始化）。
- 私有资源目录（原 `tvbox-catalog.json`）通过 `PUT /api/admin/catalog`（携带 `ADMIN_KEY`）写入 D1；Cron 依赖该表刷新。
- 访客统计存 `visitor_events`；跨 Worker 实例由 `UNIQUE(ukey_hash,day)` 正确去重（原单实例进程内去重，Workers 版更准确）。

---

## 四、明确不迁移（留在 Node 容器）

- `/api/live/stream` 直播流代理：HLS/HTTP-FLV 无界长连接，超出 Workers 单请求时长上限。
- drpyS 引擎（`services/drpy/`）：独立 Node 进程 `127.0.0.1:5757`。

两者经反向代理与 Worker 前端共存；若未来 Cloudflare 提供流式长连接产品再评估。

---

## 五、已知限制

- `LIVE_ALLOW_PRIVATE` 在纯 Workers 下放行校验但出站仍被 socket 策略拦截，自建内网 IPTV 需 Node 侧。
- KV 写延迟 ~50ms（60s TTL 缓存可接受）；热点推荐数据可进一步走 `Cache API`。
- OpenNext 默认 `incrementalCache` 未启用（页面多为 force-dynamic，影响小）；需要时按
  `open-next.config.ts` 的 `r2-incremental-cache` / `kv-incremental-cache` override 启用。
