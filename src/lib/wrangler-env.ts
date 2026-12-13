/**
 * wrangler-env.ts — 部署者 vars 的运行时读取层（Worker 作用域 holder）
 *
 * Cloudflare Workers 的 process.env 不会自动带上 wrangler.toml 的 [vars]，
 * vars 通过请求 context 的 env 绑定注入。为让深层 lib 模块（env-sources /
 * env-recommend-source 等，被 site-config 间接调用）无需一路传递 vars 对象，
 * 用一个模块级 holder：
 *
 *   - 每个需要这些 env 的 route handler 入口调用 bindVars(getVars(ctx))；
 *   - 深层模块用 readVar('KEY') 读取，命中 holder；未命中时回退 process.env，
 *     因此本地 / Docker（Node）环境行为完全不变。
 *
 * 注意：holder 是「每请求」绑定的，只应读 vars，不要依赖跨请求共享。
 * 模块顶层（isolate 启动期）调用 readVar 时 holder 尚未绑定，会回退 process.env
 * （Workers 下为空）→ 得到默认值；因此需要按请求配置的常量请惰性读取。
 */

type Vars = Record<string, string | undefined>;

let bound: Vars | undefined = undefined;

/** 由 route 入口注入本次请求可用的 wrangler vars（可为 undefined → 纯 holder 降级）。 */
export function bindVars(vars: Vars | undefined): void {
  bound = vars;
}

/**
 * 读取一个 var。优先 holder（Workers），回退 process.env（Node / Docker 开发）。
 * 返回 undefined 表示未配置，调用方自行决定默认值。
 */
export function readVar(name: string): string | undefined {
  if (bound && typeof bound[name] === 'string') return bound[name];
  if (typeof process !== 'undefined' && process.env && typeof process.env[name] === 'string') {
    return process.env[name];
  }
  return undefined;
}
