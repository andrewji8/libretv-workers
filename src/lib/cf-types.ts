/**
 * cf-types.ts — Cloudflare 绑定的最小结构类型（无需 @cloudflare/workers-types 依赖）
 *
 * 实际运行时这些对象由 Cloudflare 注入（D1 / KV），这里只声明用到的方法签名，
 * 保持项目可独立 type-check，避免把整包 workers-types 拉进 Next 构建。
 * 若部署者希望获得更完整的类型提示，可额外安装 @cloudflare/workers-types 并全局引入。
 */

/** D1 预编译语句（bind 后可直接执行） */
export interface D1BoundStatement {
  run(): Promise<{ success: boolean; meta: { changes: number; last_row_id?: number | null } }>;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[]; success: boolean }>;
}

/** D1 prepare() 返回的语句：可直接执行，也可先 bind 位置参数再执行 */
export interface D1Statement extends D1BoundStatement {
  bind(...values: (string | number | bigint | boolean | null | ArrayBuffer | Uint8Array | undefined)[]): D1BoundStatement;
}

/** D1 数据库绑定（wrangler.toml 中 binding 名 DB） */
export interface D1Database {
  prepare(query: string): D1Statement;
  exec(sql: string): Promise<{ results: unknown[] }>;
}

/** KV 命名空间（本仓库只用 get / put / delete，结构声明） */
export interface CacheNs {
  get(key: string, typeOrOptions?: 'text' | 'json' | 'arrayBuffer'): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * spider-bridge 需要的运行时上下文（drpy 配置 + KV 缓存）。
 * 由 bindings.getSpiderEnv 从 route context 组装；纯点播部署这些字段缺省。
 */
export interface SpiderCtx {
  DRPY_ENABLED?: string;
  DRPY_BASE_URL?: string;
  DRPY_API_KEY?: string;
  DRPY_MODULES?: string;
}

// 让裸 D1Database / CacheNs 在任意文件里都能通过类型检查（ambient 全局）。
// 运行时对象仍由 Cloudflare 注入；这里只是类型声明，不影响 bundle。
declare global {
  type D1Database = import('./cf-types').D1Database;
  type D1Statement = import('./cf-types').D1Statement;
  type D1BoundStatement = import('./cf-types').D1BoundStatement;
  type CacheNs = import('./cf-types').CacheNs;
}
