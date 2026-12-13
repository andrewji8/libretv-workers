# libraryTV（原 MQTV）· Cloudflare Workers 版

一个**纯点播 + 管理后台 + 首页推荐**的在线视频聚合站，跑在 Cloudflare Workers 上。

- 输入：TVBOX / 苹果CMS（APIPHP）采集接口、m3u8 直链、央视 EPG 等点播源
- 输出：搜索 → 详情 → 播放的完整链路，外加一个管理后台用于管理源、站点配置与目录同步
- 无服务器：D1（SQLite）存配置与统计，KV 存短缓存，Cron 定时刷新目录，全部按用量计费、免费额度内零成本

> 这是 `mqtv`（Next.js，Node 容器版）面向 Cloudflare Workers 的重构子集。
> **直播流代理（`/api/live/stream` 长连接）与 drpyS 引擎不在本仓库范围内**，仍由独立的 Node 服务承接（见「明确不迁移」节）。
## 作者 / About the Author

- **独立开发完成**：**andrewji8** —— 本项目的发起、整体设计、全部代码、Cloudflare 部署与线上排障均由 andrewji8 独立完成。
- **实现协助**：AI 编程代理 **Agnes**（来自 Agnes AI）在编码、构建、测试、部署与文档撰写过程中提供协助。
- 后续维护 / 反馈：GitHub Issues & Discussions。

> 你不需要替换名字，但如果你用的是 GitHub 句柄 `andrewji8`，想换成真实署名或团队名，改上面这一行即可。

## 功能范围（本仓库支持什么）

| 模块 | 说明 | 状态 |
| --- | --- | --- |
| 点播源接入 | 苹果CMS（APIPHP）、T4、drpy 等采集接口 | ✅（drpy 需 Node 侧，见「明确不迁移」） |
| TVBOX 订阅导入 | 管理后台粘贴订阅 URL 或 JSON，自动解析 31 类源的 `api`/`address` 字段 | ✅ |
| 聚合搜索 | 前端并行聚合全部启用源，单源失败不影响整体，结果带来源标识 | ✅ |
| 详情/播放 | 列表→详情→HLS 播放链路，支持图片防盗链代理（`/api/img`） | ✅ |
| 首页推荐 | 默认源（可配 `DEFAULT_RECOMMEND_SOURCE`）热榜/周榜（豆瓣） | ✅ |
| 管理后台 | `/admin`：站点配置、点播源、直播源、目录订阅、访问统计 | ✅ |
| 访问统计 | D1 `visitor_events`，跨实例去重（`UNIQUE(ukey_hash,day)`） | ✅ |
| 定时目录刷新 | Cron 每天 05:00（北京）触发，4 天锚点槽位判定 + 幂等 | ✅ |
| 直播流代理 | `/api/live/stream` 无界长连接 | ❌ 留在 Node 侧 |
| drpyS 引擎 | 独立 Node 进程 `127.0.0.1:5757` | ❌ 留在 Node 侧 |

## 技术栈

- **前端/框架**：Next.js（App Router，全部路由 `runtime='nodejs'`）+ React + Tailwind CSS
- **Cloudflare 侧**：Workerd 运行时（`nodejs_compat` 兼容层）+ OpenNext for Cloudflare（`@opennextjs/cloudflare`）
  - ⚠️ 原 `@cloudflare/next-on-workers` 已被官方下架，本仓库使用其官方继任者 OpenNext
- **存储**：D1（SQLite，5 张表）+ KV（60s 短缓存/限流）
- **定时任务**：Cron Triggers（`0 21 * * *` UTC，即北京 05:00）
- **安全**：管理后台 `ADMIN_KEY` Bearer 鉴权 + Web Crypto 恒定时间比较（防时序攻击）
- **测试**：Vitest（`npm test`，核心解析/搜索/播放链路均有单测）

## 架构一览

```
浏览器 ──▶ Cloudflare Edge ──▶ libretv (Worker)
                                        ├── worker-entry.ts   HTTP + cron 单入口
                                        │    ├── OpenNext (Next.js 25 条 API 路由)
                                        │    └── cron-sync.ts  定时目录同步
                                        ├── D1「mqtv」  site_config / source_presets /
                                        │                visitor_events / source_health /
                                        │                catalog_defs
                                        ├── KV「mqtv-cache」  搜索/详情/限流 60s 缓存
                                        └── 上游采集源（苹果CMS / T4 / m3u8 / EPG）
```

关键点：
- 所有绑定（D1/KV/vars）通过 `src/lib/cf-context.ts` 的 `getCloudflareContext()` 获取，**不是** Next route handler 的第二参数 `ctx`（OpenNext 与 next-on-workers 的最大差异）
- 搜索缓存 key 由「关键词 + 全部源 URL」拼接而成，多源时会超过 KV 512 字节 key 上限，`kv-cache.ts` 会自动归一化为 SHA-256 摘要（L1 内存 + L2 KV 共用同一逻辑 key）
## 开始之前（小白必读）

需要以下三样，全部免费：

1. **Node.js ≥ 18**（建议 20+）：`node -v` 查看版本，没有就从 https://nodejs.org 下载 LTS
2. **一个 Cloudflare 账号**：https://dash.cloudflare.com 注册
3. **一套可用的 D1/KV 资源**：本仓库 `wrangler.jsonc` 里的 `database_id` / `id` 已是 `REPLACE_WITH_...` 占位符（不携带任何真实资源）。
   **你想部署到自己的账号**，需按「快速开始」第 2 步在自己账户下创建 D1/KV 并回填这两个占位符，否则部署会失败

> ⚠ 本仓库**不包含**任何 token/密钥。`wrangler.jsonc` 里的 D1/KV id 只是资源指针；真正的访问凭证（`CLOUDFLARE_API_TOKEN` 或 `wrangler login` 会话、`ADMIN_KEY`、`PROXY_SECRET`）都从未提交到仓库。

## 快速开始（从零部署到你自己的账号）

```bash
# 0) 克隆并安装依赖
git clone https://github.com/andrewji8/your-repo-name   # 换成你的仓库
cd your-repo-name
npm install

# 1) 登录 Cloudflare（二选一）
#    方式 A（推荐）：OAuth 登录，不需要任何 token 文件
npx wrangler login
#    方式 B：API token（存到本地 .env，不要提交）
export CLOUDFLARE_API_TOKEN=cf_xxx   # Windows: $env:CLOUDFLARE_API_TOKEN="cf_xxx"

# 2) 在你的账户下创建 D1 与 KV（拿到新 id）
npx wrangler kv namespace create mqtv-cache   # 输出形如 {binding: CACHE, id: xxx}
npx wrangler d1 create mqtv                   # 输出 {binding: DB, database_id: xxx, ...}

# 3) 把新 id 写进 wrangler.jsonc（替换原账号的 id）
#    d1_databases[0].database_id  与  kv_namespaces[0].id

# 4) 建表（迁移）+ 播种
npx wrangler d1 migrations apply mqtv --remote

# 5) 设置敏感变量（管理后台密钥必填）
npx wrangler secret put ADMIN_KEY      # 回车后粘贴 24+ 位随机字符串
npx wrangler secret put PROXY_SECRET   # 可选

# 6) 构建 + 部署
npx opennextjs-cloudflare build        # 生成 .open-next/
npx wrangler deploy                    # 打包并注册 cron 触发器

# 7) 打开后台（你的 Worker 域名）
#    https://<worker-name>.<your-subdomain>.workers.dev/admin
#    输入刚才的 ADMIN_KEY 登录
```

> 部署命令二选一即可：`npx wrangler deploy` 与 `npx opennextjs-cloudflare deploy` 都是官方入口（OpenNext 包了一层构建+部署）。仓库 `package.json` 里的 `deploy` 脚本 = `opennextjs-cloudflare build && opennextjs-cloudflare deploy`。

### 验证部署成功

```bash
curl https://<worker>.workers.dev/api/health
# 期望：{"ok":true,"version":"..."}

curl https://<worker>.workers.dev/api/status
# 期望：200，返回站点配置
```

### 后台里做的事（按顺序）

1. **登录**：`/admin`，Bearer 密钥填 `ADMIN_KEY` 的值
2. **导入点播源**：在「点播源 / 订阅」里粘贴 TVBOX 订阅 URL（或直接把订阅 JSON 粘进去），点保存
   - 源必须是**苹果CMS/T4 标准接口**（`api.php/provide/vod` 之类），drpy 类型源会被拒绝（本仓库未含 drpy 引擎）
3. **测试源**：每个源有「测试」按钮，会发一个 `?ac=list` 探测，确认 `HTTP 200 + JSON` 才保留
4. **保存配置**：绿色「配置已保存」即成功
5. **前台搜索**：打开 Worker 主域名，搜索一个词，确认结果里出现各源条目并能进入播放页
## 管理后台（/admin）

所有写接口都需要 `Authorization: Bearer <ADMIN_KEY>`（前端登录页帮你填，手动调 API 时自己带）。

| 路由 | 用途 |
| --- | --- |
| `GET/PUT /api/admin/config` | 读/写站点配置（名称、公告、推荐源、启用源列表…） |
| `GET /api/admin/sources` | 当前源目录（点播 + 直播） |
| `POST /api/admin/subscribe` | 导入 TVBOX 订阅（URL 或 JSON 文本） |
| `POST /api/admin/source/test` | 探测单个源是否可用（发 `ac=list`） |
| `GET /api/admin/stats` | 访问统计（来自 D1 `visitor_events`） |
| `PUT /api/admin/catalog` | 写私有资源目录（Cron 同步依赖此表） |

保存配置失败排障：
- **HTTP 400 “源名称不能为空且不能超过 128 个字符”**：手动添加的某条源 entry 名称为空，删掉空条目再保存
- **HTTP 500 “配置读取或保存失败，请检查 D1 数据库”**：历史上两个真实根因（都已修复，但值得知道）：
  1. D1 命名参数绑定（`:data` + `bind({})`）在 workerd 上被拒 → 已全部改为位置参数 `?`（`src/lib/d1.ts`、`source-catalog-store.ts`）
  2. 早期 `site_config` 种子行 `data='{}'` 被误判为“已配置”导致 503 → 现在 `'{}'` 是“未配置”哨兵，走 env 初始化

## 前台使用

- `/`：首页 + 推荐（默认 `hot-list`，可被站点配置覆盖）
- 搜索：输入关键词，聚合全部启用源；结果条目带「来源」标签，点击进入详情/播放
- 播放：HLS 通过 Worker 代理（绕防盗链）；图片也走 `/api/img` 代理
- 失败容错：单源 403/超时/非 JSON 不影响整体，后台会自动阶梯停用长期失败的源（`source_health` 表）

## 本地开发（Miniflare 模拟 D1/KV）

```bash
# 复制变量样例，填上自己的 ADMIN_KEY
cp .dev.vars.example .dev.vars   # Windows: Copy-Item .dev.vars.example .dev.vars

# 本地起 D1 模拟（首次会问是否创建）
npx wrangler d1 create mqtv --local   # 或跳过，wrangler dev 自动建

# 本地调试（http://127.0.0.1:8787）
npx wrangler dev --local

# 手动触发一次 cron（验证目录刷新链路）
curl http://127.0.0.1:8787/cdn-cgi/local/scheduled

# 跑测试
npm test                # vitest run
npm run typecheck       # tsc --noEmit
npm run lint            # eslint src
```

> 本地 dev 与线上共用同一套 `wrangler.jsonc`；`.dev.vars` 里的密钥只在本地生效，不会上传。
> 本地 D1 是隔离的 SQLite 文件（`.wrangler/state`），重置：`npx wrangler d1 execute mqtv --local --command "DELETE FROM site_config"` 再插种子行。
## 定时任务（Cron）

`wrangler.jsonc` 顶层 `triggers.crons = ["0 21 * * *"]`（UTC 21:00 ≈ 北京 05:00）触发 `worker-entry.ts` 的 `scheduled`，委托根目录 `cron-sync.ts`。

- **4 天锚点槽位判定**：从 `2026-10-09 05:00` 起每 4 天为槽，到期才真正刷新，漏跑/重启后下一个触发自动补执行（幂等，D1 记 `lastAttempt`）
- 单入口设计：HTTP 与 cron 共享同一 bundle（worker-entry.ts），日志不隔离——这是有意为之的兼容性选择

## 数据表（D1 `mqtv`，迁移 `migrations/0001_init.sql`）

| 表 | 用途 |
| --- | --- |
| `site_config` | 单行站点配置（乐观锁 `revision`），种子 `data='{}'` 视为未配置 |
| `source_presets` | 点播/直播源目录（含订阅同步结果） |
| `visitor_events` | 访问事件，`UNIQUE(ukey_hash,day)` 跨实例去重 |
| `source_health` | 源健康度与阶梯停用状态 |
| `catalog_defs` | 私有资源目录定义（Cron 依赖） |

重置/初始化：D1 空库时按 `wrangler.jsonc` 的 `DEFAULT_*` vars 初始化；私有目录通过 `PUT /api/admin/catalog` 写入。

## 模块替换对照（Node → Workers，为什么这样改）

| 原（Node） | 现（Workers） | 文件 |
| --- | --- | --- |
| `node:fs/promises` 文件存储 | D1 单行表 + 乐观锁 | `d1.ts` `site-config.ts` `source-presets.ts` `visitor-store.ts` `source-catalog-store.ts` |
| 进程内 Map TTL 缓存 | L1 isolate 内存 + L2 KV | `kv-cache.ts` `fetch-utils.ts` |
| `node:crypto` | Web Crypto（`crypto.subtle` + 恒定时间比较） | `web-crypto.ts` `auth.ts` `admin-guard.ts` |
| `Buffer` base64 | `btoa`/`atob` + `TextEncoder` | `buffer.ts` |
| `node:zlib` gunzip（EPG） | `DecompressionStream` | `xmltv.ts` |
| `node:dns` SSRF 预检 | 删除（Workers 出口 socket 层拦私网 IP） | `ssrf.ts` |
| 进程内 `setInterval` | Cron Trigger + 4 天锚点 | `worker-entry.ts` `cron-sync.ts` |
| wrangler `[vars]`/`ctx` 第二参 | `getCloudflareContext().env` | `cf-context.ts` `bindings.ts` `wrangler-env.ts` |

运行时绑定类型在 `src/lib/cf-types.ts`（结构声明，无需 `@cloudflare/workers-types` 参与编译）。
## 避坑指南（按踩中频率排序，本项目真实事故复盘）

### 1. `@cloudflare/next-on-workers` 已下架 → 用 OpenNext
npm 上 `@cloudflare/next-on-workers` 已 404（官方停止维护，GitHub 仓库也删了）。本仓库已切到官方继任者 **OpenNext for Cloudflare**（`@opennextjs/cloudflare`）。两者最大差异：绑定不在 route handler 的 `ctx` 第二参，而在 `getCloudflareContext()`。看到网上旧教程用 `ctx.env.DB` 的，那是 next-on-workers 的写法，在 OpenNext 下拿不到。

### 2. D1 命名参数绑定在 workerd 上被拒
`db.prepare('INSERT ... VALUES (:data, :rev)').bind({data, rev})` 在本地 Miniflare 能跑，线上 workerd 报 `D1_TYPE_ERROR: Type 'object' not supported`。必须全用位置参数：`bind('? ... ?', data, rev)`。本项目 `d1.ts` / `source-catalog-store.ts` 已全部改为位置绑定。**新增任何 D1 写操作时保持位置绑定**。

### 3. KV key 上限 512 字节
搜索缓存 key = 关键词 + 全部启用源的 URL 拼接，29 源时约 1400 字节，直接 `KV.get` 会 414 → 未捕获 → 整条 `/api/search` 500（现象：前端“搜索暂时失败”，但少源测试正常）。修复：`kv-cache.ts` 在 key UTF-8 字节 > 512 时归一化为 SHA-256 摘要（L1/L2 共用）。**任何新缓存路径不要绕过 `getCache/setCache` 直接拼 key 打 KV**。

### 4. `site_config` 种子行 `'{}'` 必须当“未配置”
D1 迁移会插 `data='{}'` 种子行；早期代码把它当已配置返回，导致后台保存前一直 503/500。现在 `readSiteConfig` 把 `'{}'` 当哨兵走 env 初始化。改 `site-config.ts` 时别破坏这个判断。

### 5. D1/KV 的 id 是账户级的
`wrangler.jsonc` 里写的 `database_id`/KV `id` 只属于原作者的 Cloudflare 账户。克隆后部署到自己账号**必须先 `wrangler d1 create` / `kv namespace create` 并替换 id**，否则要么 404、要么误写到别人资源。

### 6. `wrangler.jsonc` 顶层 `migrations_dir` 字段
新版 wrangler（4.x）拒绝顶层 `migrations_dir` 字段；迁移文件放默认 `./migrations/` 即可，`wrangler d1 migrations apply mqtv --remote` 会自动读。不要按旧版教程加这个字段。

### 7. 上游源失败是常态，不是 bug
29 源聚合搜索里 10 个左右失败（403、非 JSON、超时）属正常：单源失败被隔离，后台阶梯停用（`source_health`）会逐步摘掉坏源。不要为“全绿”去逐个修上游——它们不受你控制。

### 8. 直播/内网源在纯 Workers 上不通
`LIVE_ALLOW_PRIVATE=1` 能过校验，但 workerd 出站 socket 层仍拦 RFC1918。自建内网 IPTV / 需要 `/api/live/stream` 长连接的场景必须回 Node 侧服务，用反向代理与 Worker 共存。

### 9. 本地 dev 与线上的 D1 不是同一个
`wrangler dev --local` 用 Miniflare 本地 SQLite（`.wrangler/state`），线上用 D1 远程。本地能复现 500 ≠ 线上同因。查线上问题用 `npx wrangler tail`（看真实堆栈）+ `wrangler d1 execute mqtv --remote --command "..."` 核对数据。

### 10. Windows PowerShell 坑（本项目开发环境就是 PS 5.1）
不支持 `&&`/`||`；`curl` 是 `Invoke-WebRequest` 别名，要用 `curl.exe`；多行 `edit` 工具对 CRLF 文件容易匹配失败，大段替换用 PowerShell `[System.IO.File]` 或单行手术式编辑。

## 明确不迁移（留在 Node 侧）

- `/api/live/stream`：HLS/HTTP-FLV 无界长连接，超 Workers 单请求时长上限
- drpyS 引擎（`services/drpy/`，独立 Node 进程 `127.0.0.1:5757`）：本仓库 `DRPY_ENABLED=0`，drpy 源请求会直接 400
- `package.json` 里的 `drpy:install/start` 脚本与 `scripts/*.mjs` **未随仓库提供**（需要 drpy 的请保留 Node 侧副本）

## FAQ

- **为什么 25 条 API 路由都是 `runtime='nodejs'`？** OpenNext 把 Next 跑在 workerd 的 nodejs_compat 上，nodejs 运行时才拿得到 `node:fs`/`node:crypto` 的替代物与 D1/KV 绑定；edge 运行时在 OpenNext 下没有意义
- **免费额度够不够？** Workers 免费额度 10 万请求/天 + D1 1GB 读/2GB 写/月 + KV 1GB，个人站绰绰有余；商用站注意 D1 写请求按量计费
- **改站点名称/公告在哪？** 后台「站点配置」页，保存进 D1 `site_config`
- **推荐源能换成自己订阅里的某个源吗？** 可以，站点配置里选 `recommendSource`，或 `wrangler.jsonc` 的 `DEFAULT_RECOMMEND_SOURCE` 设默认
- **Cron 能改频率吗？** `triggers.crons` 改成你想要的 cron 表达式（注意 4 天锚点槽位逻辑在 `cron-sync.ts`，改动后自行验证幂等）

## 参考资源

- OpenNext for Cloudflare（npm 包 `@opennextjs/cloudflare`，包 README 即文档；上游仓库 cloudflare/opennextjs）
- Cloudflare D1 文档：https://developers.cloudflare.com/d1
- Cloudflare KV：https://developers.cloudflare.com/kv
- Cron Triggers：https://developers.cloudflare.com/workers/platform/triggers/cron-triggers/
- wrangler CLI：https://developers.cloudflare.com/workers/wrangler/
- TVBOX 订阅格式示例：https://raw.githubusercontent.com/wlongdan/tvbox/main/config.json（31 个点播 + 1 个央视直播，可直接在后台导入）
- 苹果CMS（APIPHP）接口规范：`?ac=list` / `?ac=videolist&wd=&ids=` / `?ac=detail&ids=`，返回 `{code, pagecount, list[], class[]}`
- 本项目部署实录（内部文档）：`DEPLOYMENT.md`（与本 README 互补，偏实施细节）

## 安全注意事项

1. **`ADMIN_KEY` 不设等于裸奔**：所有 `/api/admin/*` 写接口都靠这一个 Bearer 密钥。生成 24+ 位随机串，别用 `admin123`。线上改密：`npx wrangler secret put ADMIN_KEY`
2. **不要把 token 提交进仓库**：`cf-token.txt`、`.env`、`.dev.vars` 已在 `.gitignore`；API token 建议存 `.env` 或改用 `wrangler login` OAuth
3. **源内容自行把关**：TVBOX 订阅里的源含成人向分类，对外部署建议后台禁用或加访问门槛，避免前台默认聚合带出
4. **上游源不受你控制**：随时可能 403/跑路，后台自动阶梯停用是常态，定期在后台“源测试”里清一次
5. **D1/KV 绑定 id 是资源指针，不是凭证**：本仓库 `wrangler.jsonc` 里的 `database_id` / `id` 已替换为 `REPLACE_WITH_...` 占位符（不泄露原作者线上资源）。克隆者必须按「快速开始」第 2 步在自己账户下创建并回填，否则 `wrangler deploy` 会因找不到资源而失败
