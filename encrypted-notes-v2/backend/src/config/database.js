// database.js v3.0.0
/**
 * 数据库连接配置
 * 从原始 worker.js 提取的 D1 数据库初始化逻辑
 * 
 * v3.0.0 新增：启动时自动检测并应用缺失的数据库迁移
 */

/**
 * 获取 D1 数据库实例
 * 在 Cloudflare Workers 环境中，env.DB 由 wrangler.toml 绑定注入
 * @param {Object} env - Workers 环境变量
 * @returns {D1Database} D1 数据库实例
 */
export const getDB = (env) => {
  return env.DB;
};

// ==============================================
// 自动迁移：确保数据库 schema 最新
// ==============================================

/**
 * 启动时自动检测并应用缺失的数据库迁移
 * 解决本地开发/部署时迁移未执行的问题
 * 
 * 检测逻辑：
 * 1. 用 PRAGMA table_info 检查列是否存在
 * 2. 如果缺失，执行 ALTER TABLE ADD COLUMN
 * 3. 结果缓存，同一环境只检测一次
 */
const _migrationCache = new Map();
const _migrationPromises = new Map();

export const ensureMigrations = async (env) => {
  const cacheKey = env.ENVIRONMENT || 'default';
  if (_migrationCache.has(cacheKey)) return;
  
  // 如果迁移正在进行中，等待它完成
  if (_migrationPromises.has(cacheKey)) {
    return _migrationPromises.get(cacheKey);
  }

  // 创建迁移 Promise 并缓存（防止并发执行）
  const migrationPromise = _runMigrations(env, cacheKey);
  _migrationPromises.set(cacheKey, migrationPromise);
  return migrationPromise;
};

async function _runMigrations(env, cacheKey) {
  try {
    const DB = getDB(env);

    // 1. 检查 notes 表的列信息
    const columns = await DB.prepare("PRAGMA table_info(notes)").all();
    const columnNames = (columns.results || []).map(c => c.name);

    // 2. 添加 last_access_at 列（如不存在）
    // 注意：D1 不允许 CURRENT_TIMESTAMP 作为 ALTER TABLE 的 DEFAULT，使用 NULL 代替
    if (!columnNames.includes('last_access_at')) {
      console.log("[DB Migration] 添加 last_access_at 列...");
      await DB.prepare(
        "ALTER TABLE notes ADD COLUMN last_access_at DATETIME DEFAULT NULL"
      ).run();
      console.log("[DB Migration] last_access_at 列已添加");
    }

    // 3. 添加 is_hot 列（如不存在）
    if (!columnNames.includes('is_hot')) {
      console.log("[DB Migration] 添加 is_hot 列...");
      await DB.prepare(
        "ALTER TABLE notes ADD COLUMN is_hot INTEGER DEFAULT 1"
      ).run();
      console.log("[DB Migration] is_hot 列已添加");
    }

    // 4. 创建 last_access_at 索引（如不存在）
    const indexes = await DB.prepare("PRAGMA index_list(notes)").all();
    const indexNames = (indexes.results || []).map(i => i.name);
    if (!indexNames.includes('idx_notes_last_access')) {
      console.log("[DB Migration] 创建 idx_notes_last_access 索引...");
      await DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_notes_last_access ON notes(last_access_at)"
      ).run();
      console.log("[DB Migration] 索引已创建");
    }

    // 5. 将现有笔记初始化为热数据（如果 is_hot 为 NULL）
    // 使用固定的 ISO 时间字符串代替 CURRENT_TIMESTAMP（D1 兼容性）
    const nowStr = new Date().toISOString().replace('T', ' ').replace('Z', '');
    await DB.prepare(
      "UPDATE notes SET is_hot = 1, last_access_at = ? WHERE is_hot IS NULL"
    ).bind(nowStr).run();

    // 6. 检查 event_logs 表是否存在（用于事件日志持久化）
    const tableCheck = await DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='event_logs'"
    ).first();
    
    if (!tableCheck) {
      console.log("[DB Migration] 创建 event_logs 表...");
      await DB.prepare(`
        CREATE TABLE IF NOT EXISTS event_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL,
          time TEXT NOT NULL,
          type TEXT NOT NULL,
          description TEXT NOT NULL,
          operator TEXT DEFAULT '管理员',
          status TEXT DEFAULT '成功',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `).run();
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_event_logs_user_id ON event_logs(user_id)").run();
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_event_logs_time ON event_logs(time)").run();
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_event_logs_user_time ON event_logs(user_id, time)").run();
      console.log("[DB Migration] event_logs 表已创建");
    }

    console.log("[DB Migration] 所有迁移检查完成");
    _migrationCache.set(cacheKey, true);
  } catch (error) {
    console.error("[DB Migration] 迁移检查失败:", error.message);
    // 不阻塞应用启动，只是缓存可能降级
  } finally {
    _migrationPromises.delete(cacheKey);
  }
}
