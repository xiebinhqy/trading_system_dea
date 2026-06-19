// database.js v4.0.0
/**
 * 数据库连接配置
 * 
 * v4.0.0 新增：
 * - KV 持久化迁移版本记录，冷启动跳过 PRAGMA 查询
 * - 迁移版本常量，后续只需递增版本号
 */

const MIGRATION_VERSION_KEY = 'db_migration_version';
const CURRENT_MIGRATION_VERSION = 13; // 当前迁移版本号（递增此值触发迁移）
// v10: 首次启动时自动创建核心表（users/categories/notes），兼容空数据库启动
// v11: 添加性能复合索引 + is_hot 索引 + users 恢复码索引
// v12: 修复 staging 环境 users 表列名迁移（key_hash → public_key, recovery_code → recovery_code_hash）
// v13: 修复 shares 表不存在导致索引创建失败

/**
 * 获取 D1 数据库实例
 * @param {Object} env - Workers 环境变量
 * @returns {D1Database}
 */
export const getDB = (env) => env.DB;

// ==============================================
// 自动迁移：确保数据库 schema 最新
// ==============================================

const _migrationCache = new Map();
const _migrationPromises = new Map();

/** 尝试从 KV 获取缓存的迁移版本 */
async function _getCachedMigrationVersion(env) {
  try {
    if (env.NOTES_CACHE) {
      const version = await env.NOTES_CACHE.get(MIGRATION_VERSION_KEY);
      if (version !== null) return parseInt(version, 10);
    }
  } catch (_) {}
  return 0;
}

/** 将迁移版本写入 KV */
async function _setCachedMigrationVersion(env, version) {
  try {
    if (env.NOTES_CACHE) {
      await env.NOTES_CACHE.put(MIGRATION_VERSION_KEY, String(version), { expirationTtl: 86400 * 365 });
    }
  } catch (_) {}
}

export const ensureMigrations = async (env) => {
  const cacheKey = env.ENVIRONMENT || 'default';

  // 1. 内存缓存优先
  if (_migrationCache.has(cacheKey)) return;

  // 2. KV 持久缓存：如果迁移版本匹配，直接跳过
  const kvVersion = await _getCachedMigrationVersion(env);
  if (kvVersion >= CURRENT_MIGRATION_VERSION) {
    _migrationCache.set(cacheKey, true);
    return;
  }

  // 3. 防止并发执行
  if (_migrationPromises.has(cacheKey)) {
    return _migrationPromises.get(cacheKey);
  }

  const migrationPromise = _runMigrations(env, cacheKey);
  _migrationPromises.set(cacheKey, migrationPromise);
  return migrationPromise;
};

async function _runMigrations(env, cacheKey) {
  try {
    const DB = getDB(env);

    // ==============================================
    // 0. 确保核心表存在（首次启动时创建）
    // ==============================================
    console.log("[DB Migration] 检查核心表是否存在...");
    
    // users 表
    await DB.prepare(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        public_key TEXT NOT NULL UNIQUE,
        recovery_code_hash TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `).run();

    // categories 表（使用 name 列，与 v4.0.0 统一）
    await DB.prepare(`
      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        color TEXT DEFAULT '',
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `).run();

    // notes 表（使用 title/content/category/tags 列，与 v4.0.0 统一）
    await DB.prepare(`
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        category TEXT DEFAULT '',
        tags TEXT DEFAULT '',
        revision_count INTEGER DEFAULT 1,
        is_hot INTEGER DEFAULT 1,
        last_access_at DATETIME DEFAULT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        deleted_at DATETIME DEFAULT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `).run();

    // 1. 检查现有的 notes 表列（兼容旧版 v1 列名）
    const columns = await DB.prepare("PRAGMA table_info(notes)").all();
    const columnNames = (columns.results || []).map(c => c.name);

    // 1a. 旧版 v1 列的兼容：如果存在 title_cipher 但没有 title，添加并同步
    if (columnNames.includes('title_cipher') && !columnNames.includes('title')) {
      console.log("[DB Migration] 添加 notes.title 列（从旧的 title_cipher 迁移）...");
      await DB.prepare("ALTER TABLE notes ADD COLUMN title TEXT DEFAULT ''").run();
    }
    if (columnNames.includes('ciphertext') && !columnNames.includes('content')) {
      await DB.prepare("ALTER TABLE notes ADD COLUMN content TEXT DEFAULT ''").run();
    }
    if (columnNames.includes('category_cipher') && !columnNames.includes('category')) {
      await DB.prepare("ALTER TABLE notes ADD COLUMN category TEXT DEFAULT ''").run();
    }
    if (columnNames.includes('tags_cipher') && !columnNames.includes('tags')) {
      await DB.prepare("ALTER TABLE notes ADD COLUMN tags TEXT DEFAULT ''").run();
    }

    // 1b. v1→v2 数据同步：将 v1 列数据复制到 v2 列
    if (columnNames.includes('title_cipher') && columnNames.includes('title')) {
      console.log("[DB Migration] 同步 v1→v2 笔记数据...");
      const v1ToV2Map = [
        { v1: 'title_cipher', v2: 'title' },
        { v1: 'ciphertext', v2: 'content' },
        { v1: 'category_cipher', v2: 'category' },
        { v1: 'tags_cipher', v2: 'tags' }
      ];
      for (const mapping of v1ToV2Map) {
        if (columnNames.includes(mapping.v1)) {
          await DB.prepare(
            `UPDATE notes SET ${mapping.v2} = ${mapping.v1} WHERE (${mapping.v2} IS NULL OR ${mapping.v2} = '') AND ${mapping.v1} IS NOT NULL AND ${mapping.v1} != ''`
          ).run();
        }
      }
      console.log("[DB Migration] v1→v2 数据同步完成");
    }

    // 1c. 检查 categories 表的旧列名兼容
    try {
      const catColumns = await DB.prepare("PRAGMA table_info(categories)").all();
      const catColumnNames = (catColumns.results || []).map(c => c.name);
      
      // 如果存在 name_cipher 但没有 name，添加并同步
      if (catColumnNames.includes('name_cipher') && !catColumnNames.includes('name')) {
        console.log("[DB Migration] 添加 categories.name 列（从旧的 name_cipher 迁移）...");
        await DB.prepare("ALTER TABLE categories ADD COLUMN name TEXT DEFAULT ''").run();
        await DB.prepare("UPDATE categories SET name = name_cipher WHERE name = '' AND name_cipher IS NOT NULL AND name_cipher != ''").run();
        console.log("[DB Migration] categories.name 列已添加并同步数据");
      }
      // 确保 color 列存在
      if (!catColumnNames.includes('color')) {
        await DB.prepare("ALTER TABLE categories ADD COLUMN color TEXT DEFAULT ''").run();
      }
    } catch (e) {
      console.warn("[DB Migration] 检查 categories 表失败:", e.message);
    }

    // 1b0. 检查 users 表列名兼容（v1 key_hash → v2 public_key）
    try {
      const userColumns = await DB.prepare("PRAGMA table_info(users)").all();
      const userColumnNames = (userColumns.results || []).map(c => c.name);
      
      // 如果存在 key_hash 但没有 public_key，添加并迁移数据
      if (userColumnNames.includes('key_hash') && !userColumnNames.includes('public_key')) {
        console.log("[DB Migration] users 表存在 key_hash 列，迁移到 public_key...");
        await DB.prepare("ALTER TABLE users ADD COLUMN public_key TEXT DEFAULT ''").run();
        await DB.prepare("UPDATE users SET public_key = key_hash WHERE public_key = '' AND key_hash IS NOT NULL AND key_hash != ''").run();
        console.log("[DB Migration] users.public_key 列已添加并同步数据");
      }
      
      // 如果存在 recovery_code 但没有 recovery_code_hash，添加并迁移数据
      if (userColumnNames.includes('recovery_code') && !userColumnNames.includes('recovery_code_hash')) {
        console.log("[DB Migration] users 表存在 recovery_code 列，迁移到 recovery_code_hash...");
        await DB.prepare("ALTER TABLE users ADD COLUMN recovery_code_hash TEXT DEFAULT ''").run();
        await DB.prepare("UPDATE users SET recovery_code_hash = recovery_code WHERE recovery_code_hash = '' AND recovery_code IS NOT NULL AND recovery_code != ''").run();
        console.log("[DB Migration] users.recovery_code_hash 列已添加并同步数据");
      }
    } catch (e) {
      console.warn("[DB Migration] 检查 users 表列名失败:", e.message);
    }

    // 1b. 确保 user_settings 表存在
    console.log("[DB Migration] 检查 user_settings 表...");
    await DB.prepare(`CREATE TABLE IF NOT EXISTS user_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      settings TEXT NOT NULL DEFAULT '{}',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id)
    )`).run();

    // 1b2. 检查 user_settings 表的列，添加缺失的设置列
    try {
      const settingsColumns = await DB.prepare("PRAGMA table_info(user_settings)").all();
      const settingsColumnNames = (settingsColumns.results || []).map(c => c.name);
      if (!settingsColumnNames.includes('settings')) {
        console.log("[DB Migration] user_settings 表缺少 settings 列，正在添加...");
        await DB.prepare("ALTER TABLE user_settings ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'").run();
        console.log("[DB Migration] user_settings.settings 列已添加");
      }
    } catch (e) {
      console.warn("[DB Migration] 检查 user_settings 列失败:", e.message);
    }

    // 1c. 确保 note_versions 表存在
    console.log("[DB Migration] 检查 note_versions 表...");
    await DB.prepare(`CREATE TABLE IF NOT EXISTS note_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      version_number INTEGER NOT NULL DEFAULT 1,
      title TEXT DEFAULT '',
      content TEXT DEFAULT '',
      category TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      content_hash TEXT DEFAULT '',
      version_label TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (note_id) REFERENCES notes(id)
    )`).run();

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

    // 4. 添加 deleted_at 列（如不存在）- 支持软删除
    if (!columnNames.includes('deleted_at')) {
      console.log("[DB Migration] 添加 deleted_at 列...");
      await DB.prepare(
        "ALTER TABLE notes ADD COLUMN deleted_at DATETIME DEFAULT NULL"
      ).run();
      console.log("[DB Migration] deleted_at 列已添加");
    }

    // 5. 创建索引（如不存在）
    const indexes = await DB.prepare("PRAGMA index_list(notes)").all();
    const indexNames = (indexes.results || []).map(i => i.name);

    if (!indexNames.includes('idx_notes_deleted_at')) {
      console.log("[DB Migration] 创建 idx_notes_deleted_at 索引...");
      await DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_notes_deleted_at ON notes(deleted_at)"
      ).run();
      console.log("[DB Migration] idx_notes_deleted_at 索引已创建");
    }

    if (!indexNames.includes('idx_notes_last_access')) {
      console.log("[DB Migration] 创建 idx_notes_last_access 索引...");
      await DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_notes_last_access ON notes(last_access_at)"
      ).run();
      console.log("[DB Migration] 索引已创建");
    }

    // 6. 将现有笔记初始化为热数据（如果 is_hot 为 NULL）
    // 使用固定的 ISO 时间字符串代替 CURRENT_TIMESTAMP（D1 兼容性）
    const nowStr = new Date().toISOString().replace('T', ' ').replace('Z', '');
    await DB.prepare(
      "UPDATE notes SET is_hot = 1, last_access_at = ? WHERE is_hot IS NULL"
    ).bind(nowStr).run();

    // 7. 确保 shares 表存在（用于分享功能）
    const sharesTableCheck = await DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='shares'"
    ).first();
    
    if (!sharesTableCheck) {
      console.log("[DB Migration] 创建 shares 表...");
      await DB.prepare(`
        CREATE TABLE IF NOT EXISTS shares (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL,
          note_id TEXT NOT NULL,
          share_key TEXT NOT NULL UNIQUE,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `).run();
      console.log("[DB Migration] shares 表已创建");
    }

    // 7b. 修复 categories 表中 id 为 NULL 的记录（v1→v2 迁移遗留问题）
    try {
      const nullIdCats = await DB.prepare("SELECT rowid FROM categories WHERE id IS NULL OR id = ''").all();
      if (nullIdCats.results && nullIdCats.results.length > 0) {
        console.log("[DB Migration] 修复 " + nullIdCats.results.length + " 条分类记录的 null id...");
        const ts = Date.now();
        for (const row of nullIdCats.results) {
          // 使用 rowid 和时间戳生成唯一 UUID
          await DB.prepare("UPDATE categories SET id = ? WHERE rowid = ? AND (id IS NULL OR id = '')").bind('fix-' + ts + '-' + row.rowid, row.rowid).run();
        }
        console.log("[DB Migration] 分类 null id 修复完成");
      }
    } catch (e) {
      console.warn("[DB Migration] 修复分类 null id 失败:", e.message);
    }

    // 8. 添加性能索引（复合索引，加速查询）
    console.log("[DB Migration] 创建性能索引...");
    try {
      // 核心查询索引：笔记列表（WHERE user_id=? AND deleted_at IS NULL ORDER BY updated_at DESC）
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_notes_user_deleted_updated ON notes(user_id, deleted_at, updated_at DESC)").run();
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_notes_user_id ON notes(user_id, id)").run();
      // 热笔记索引（WHERE user_id=? AND is_hot=1）
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_notes_user_is_hot ON notes(user_id, is_hot)").run();
      // 仅在 category 列存在时创建索引
      if (columnNames.includes('category')) {
        await DB.prepare("CREATE INDEX IF NOT EXISTS idx_notes_user_category ON notes(user_id, category)").run();
      }
      // 用户恢复码索引
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_users_recovery_code ON users(recovery_code_hash)").run();
      // 分享列表索引
      await DB.prepare("CREATE INDEX IF NOT EXISTS idx_shares_user_created ON shares(user_id, created_at DESC)").run();
      console.log("[DB Migration] 性能索引已创建");
    } catch (e) {
      console.error("[DB Migration] 索引创建失败:", e.message);
    }

    // 9. 检查 event_logs 表是否存在（用于事件日志持久化）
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
    // 写入 KV 缓存，下次冷启动跳过迁移
    await _setCachedMigrationVersion(env, CURRENT_MIGRATION_VERSION);
  } catch (error) {
    console.error("[DB Migration] 迁移检查失败:", error.message);
    // 不阻塞应用启动，只是缓存可能降级
  } finally {
    _migrationPromises.delete(cacheKey);
  }
}
