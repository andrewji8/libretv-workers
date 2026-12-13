/**
 * source-catalog-store.ts（Workers 版）— 私有资源目录的 D1 存储
 *
 * 对应原 src/lib/source-catalog-store.ts（原读 DATA_DIR/tvbox-catalog.json 文件）。
 * 变更：
 *   - node:fs readFile → D1 catalog_defs 单行表（schema.sql）；
 *   - sourceDataPath 移除（Workers 无文件系统）；
 *   - readSourceCatalog 改为 async，需传 D1Database。
 *
 * 部署者通过 /api/admin/catalog 导入目录后调用 saveSourceCatalog 写入；
 * 不存在时返回空目录（与原"文件缺失 = 尚未配置"语义一致）。
 */

import { catalogUrl } from './source-catalog';
import type { SourceCatalog } from './source-catalog-types';

/** 写入或更新私有目录定义（catalog_defs 单行表）。 */
export async function saveSourceCatalog(db: D1Database, value: SourceCatalog): Promise<void> {
  const data = JSON.stringify(value);
  await db
    .prepare(
      `INSERT INTO catalog_defs (id, data, updated_at) VALUES (1, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET data = ?, updated_at = datetime('now')`,
    )
    .bind(data)
    .run();
}

/**
 * 读取私有目录定义。
 * 表为空（尚未配置）时返回空目录对象，与原"文件 ENOENT → 空 catalog"等价。
 * 已存在的定义但 JSON 损坏时必须抛错，不能静默清空。
 */
export async function readSourceCatalog(db: D1Database): Promise<SourceCatalog> {
  const row = await db
    .prepare('SELECT data FROM catalog_defs WHERE id = 1')
    .first<{ data: string }>();
  if (!row) return { sourceUrl: '', fetchedAt: '', groups: {} };
  let value: SourceCatalog;
  try {
    value = JSON.parse(row.data);
  } catch {
    throw new Error('私有资源目录 JSON 解析失败');
  }
  if (!value || typeof value.sourceUrl !== 'string' || !Number.isFinite(Date.parse(value.fetchedAt))
    || !value.groups || typeof value.groups !== 'object' || Array.isArray(value.groups)) {
    throw new Error('私有资源目录格式无效');
  }
  catalogUrl(value.sourceUrl, 'subscription');
  for (const items of Object.values(value.groups)) {
    if (!Array.isArray(items)) throw new Error('私有资源目录分组格式无效');
    for (const item of items) {
      if (!item || typeof item.name !== 'string' || !item.name.trim()
        || typeof item.url !== 'string' || typeof item.description !== 'string') {
        throw new Error('私有资源目录条目格式无效');
      }
      catalogUrl(item.url, 'subscription');
    }
  }
  return value;
}
