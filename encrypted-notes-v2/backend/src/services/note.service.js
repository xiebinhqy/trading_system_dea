// note.service.js v3.0.0
/**
 * 笔记业务逻辑层
 * 从原始 worker.js 提取的笔记相关核心逻辑
 * 处理笔记的增删改查
 * 所有数据端对端加密，服务器只存储不解密
 * 
 * v3.0.0 变更：
 * - 集成 KV 缓存层（冷热数据分离）
 * - 列表查询支持分页（向后兼容）
 * - 读取优先走 KV（5-10ms），回退 D1（50ms）
 * - 写入时同时写 D1 + KV
 */

import { getDB } from "../config/database.js";
import { getPaginationDefaults } from "../config/constants.js";
import * as cache from "./cache.service.js";
import { rebuildNotesListCache, onNoteAccessed } from "./hot-cold.service.js";

// ==============================================
// 笔记列表获取（核心！优先走 KV 缓存）
// ==============================================

/**
 * 获取用户所有笔记（优先从 KV 缓存读取）
 * 
 * 读取策略：
 * 1. 尝试从 KV 读取笔记列表缓存（5-10ms）
 * 2. 如果 KV 未命中，从 D1 读取并回填 KV
 * 
 * @param {Object} env - Workers 环境变量
 * @param {string} userId - 用户 ID
 * @param {Object} [options] - 分页和过滤选项
 * @param {number} [options.page=1] - 页码
 * @param {number} [options.limit=50] - 每页条数
 * @param {boolean} [options.includeContent=false] - 是否包含内容（列表页不需要）
 * @returns {Promise<Object>} { notes, total, page, limit, hasMore, fromCache }
 */
export const getNotes = async (env, userId, options = {}) => {
  const defaults = getPaginationDefaults();
  const page = options.page || defaults.page;
  const limit = Math.min(options.limit || defaults.limit, defaults.maxLimit);
  const includeContent = options.includeContent || false;

  try {
    // ===== 策略 1: 优先从 KV 缓存读取 =====
    const cachedList = await cache.getCachedNotesList(env, userId);
    if (cachedList && cachedList.notes) {
      return getNotesFromCache(cachedList, page, limit, includeContent, userId);
    }

    // ===== 策略 2: KV 未命中，从 D1 读取 =====
    return await getNotesFromD1(env, userId, page, limit, includeContent);
  } catch (error) {
    console.error("获取笔记列表失败:", error);
    // 异常时降级到 D1 直接查询
    return await getNotesFromD1(env, userId, page, limit, includeContent);
  }
};

/**
 * 从 KV 缓存中提取分页数据
 */
function getNotesFromCache(cachedList, page, limit, includeContent, userId) {
  const { notes: notesMap, hot_ids = [], cold_ids = [] } = cachedList;
  const allIds = [...hot_ids, ...cold_ids];
  const total = allIds.length;

  // 计算分页
  const offset = (page - 1) * limit;
  const pageIds = allIds.slice(offset, offset + limit);

  const notes = pageIds.map(id => {
    const summary = notesMap[id];
    if (!summary) return null;

    return {
      id,
      title_cipher: summary.title_cipher || "",
      // 列表页不返回 content（除非明确要求），前端按需加载
      ciphertext: includeContent ? "" : undefined,
      category_cipher: summary.category_cipher || "",
      tags_cipher: summary.tags_cipher || "",
      updated_at: summary.updated_at,
      created_at: summary.created_at,
      revision_count: summary.revision_count || 1,
      is_hot: summary.is_hot || false
    };
  }).filter(Boolean);

  return {
    notes,
    total,
    page,
    limit,
    hasMore: offset + limit < total,
    fromCache: true
  };
}

/**
 * 从 D1 数据库读取笔记列表（回退方案）
 */
async function getNotesFromD1(env, userId, page, limit, includeContent) {
  const DB = getDB(env);

  // 统计总数
  const countResult = await DB.prepare(
    "SELECT COUNT(*) as total FROM notes WHERE user_id = ? AND deleted_at IS NULL"
  ).bind(userId).first();
  const total = countResult?.total || 0;

  const offset = (page - 1) * limit;

  // 如果不需要 content，只查询基本字段（大幅减少传输量）
  const selectFields = includeContent
    ? "id, title, content, category, tags, revision_count, updated_at, created_at, is_hot"
    : "id, title, category, tags, revision_count, updated_at, created_at, is_hot";

  const notes = await DB.prepare(
    `SELECT ${selectFields} FROM notes WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ? OFFSET ?`
  ).bind(userId, limit, offset).all();

  const result = notes.results.map(note => ({
    id: note.id,
    title_cipher: note.title || "",
    ciphertext: includeContent ? (note.content || "") : undefined,
    category_cipher: note.category || "",
    tags_cipher: note.tags || "",
    updated_at: new Date(note.updated_at).getTime(),
    created_at: new Date(note.created_at).getTime(),
    revision_count: note.revision_count || 1,
    is_hot: !!note.is_hot
  }));

  // 回填 KV 缓存（异步，不阻塞响应）
  try {
    rebuildNotesListCache(env, userId).catch(() => {});
  } catch (_) {}

  return {
    notes: result,
    total,
    page,
    limit,
    hasMore: offset + limit < total,
    fromCache: false
  };
}

// ==============================================
// 获取单条笔记详情（热→KV，冷→D1+自动提升）
// ==============================================

/**
 * 获取单个笔记详情
 * 热笔记从 KV 读取（5ms），冷笔记从 D1 读取（50ms）+ 自动提升
 * 
 * @param {Object} env - Workers 环境变量
 * @param {string} noteId - 笔记 ID
 * @param {string} userId - 用户 ID
 * @returns {Promise<Object|null>} 笔记内容
 */
export const getNoteById = async (env, noteId, userId) => {
  try {
    // ===== 策略 1: 尝试从 KV 获取热笔记 =====
    const hotNote = await cache.getCachedHotNote(env, userId, noteId);
    if (hotNote) {
      // 记录访问（异步更新最后访问时间）
      try {
        await cache.recordAccess(env, userId, noteId);
        const DB = getDB(env);
        DB.prepare(
          "UPDATE notes SET last_access_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?"
        ).bind(noteId, userId).run().catch(() => {});
      } catch (_) {}

      return {
        id: hotNote.id,
        title_cipher: hotNote.title_cipher || "",
        ciphertext: hotNote.ciphertext || "",
        category_cipher: hotNote.category_cipher || "",
        tags_cipher: hotNote.tags_cipher || "",
        updated_at: hotNote.updated_at,
        fromCache: true
      };
    }

    // ===== 策略 2: 从 D1 读取（冷笔记或缓存未命中） =====
    const DB = getDB(env);
    const note = await DB.prepare(
      "SELECT id, title, content, category, updated_at FROM notes WHERE id = ? AND user_id = ?"
    ).bind(noteId, userId).first();

    if (!note) return null;

    // 自动提升为热数据（异步，不阻塞响应）
    try {
      onNoteAccessed(env, userId, noteId, {
        id: noteId,
        title: note.title,
        content: note.content,
        category: note.category,
        updated_at: note.updated_at
      }).catch(() => {});
    } catch (_) {}

    return {
      id: note.id,
      title_cipher: note.title || "",
      ciphertext: note.content || "",
      category_cipher: note.category || "",
      updated_at: new Date(note.updated_at).getTime(),
      fromCache: false
    };
  } catch (error) {
    console.error("获取笔记详情失败:", error);
    // 异常时降级到 D1 直接查询
    const DB = getDB(env);
    const note = await DB.prepare(
      "SELECT id, title, content, category, updated_at FROM notes WHERE id = ? AND user_id = ?"
    ).bind(noteId, userId).first();

    if (!note) return null;

    return {
      id: note.id,
      title_cipher: note.title || "",
      ciphertext: note.content || "",
      category_cipher: note.category || "",
      updated_at: new Date(note.updated_at).getTime()
    };
  }
};

// ==============================================
// 创建笔记
// ==============================================

/**
 * 创建笔记
 * 写入 D1（权威存储）+ 重建 KV 缓存
 * 
 * @param {Object} env - Workers 环境变量
 * @param {string} userId - 用户 ID
 * @param {string} title - 笔记标题（前端加密的密文）
 * @param {string} content - 笔记内容（前端加密的密文）
 * @param {string} category - 分类（前端加密的密文）
 * @returns {Promise<Object>} 创建结果
 */
export const createNote = async (env, userId, title, content, category) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "INSERT INTO notes (user_id, title, content, category, is_hot, last_access_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)"
  ).bind(userId, title, content, category || "").run();

  const noteId = result.meta?.last_row_id;

  // 重建 KV 缓存（异步，不阻塞）
  if (noteId) {
    try {
      // 写入热笔记缓存
      await cache.setCachedHotNote(env, userId, String(noteId), {
        id: String(noteId),
        title_cipher: title || "",
        ciphertext: content || "",
        category_cipher: category || "",
        updated_at: new Date().toISOString(),
        last_access_at: new Date().toISOString()
      });

      // 重建笔记列表缓存
      rebuildNotesListCache(env, userId).catch(() => {});
    } catch (_) {}
  }

  return { id: noteId, success: true };
};

// ==============================================
// 更新笔记
// ==============================================

/**
 * 更新笔记
 * 写入 D1 + 更新 KV 热笔记缓存
 * 
 * @param {Object} env - Workers 环境变量
 * @param {string} noteId - 笔记 ID
 * @param {string} userId - 用户 ID
 * @param {string} title - 笔记标题（前端加密的密文）
 * @param {string} content - 笔记内容（前端加密的密文）
 * @param {string} category - 分类（前端加密的密文）
 * @returns {Promise<Object>} 更新结果
 */
export const updateNote = async (env, noteId, userId, title, content, category) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "UPDATE notes SET title = ?, content = ?, category = ?, updated_at = CURRENT_TIMESTAMP, last_access_at = CURRENT_TIMESTAMP, is_hot = 1 WHERE id = ? AND user_id = ?"
  ).bind(title, content, category, noteId, userId).run();

  // 更新 KV 缓存（异步，不阻塞）
  try {
    // 更新热笔记缓存
    await cache.setCachedHotNote(env, userId, noteId, {
      id: noteId,
      title_cipher: title || "",
      ciphertext: content || "",
      category_cipher: category || "",
      updated_at: new Date().toISOString(),
      last_access_at: new Date().toISOString()
    });

    // 更新列表缓存
    const cachedList = await cache.getCachedNotesList(env, userId);
    if (cachedList && cachedList.notes && cachedList.notes[noteId]) {
      cachedList.notes[noteId].title_cipher = title || "";
      cachedList.notes[noteId].category_cipher = category || "";
      cachedList.notes[noteId].updated_at = Date.now();
      cachedList.notes[noteId].is_hot = true;
      await cache.setCachedNotesList(env, userId, cachedList);

      // 确保在 hot_ids 中
      if (!cachedList.hot_ids.includes(noteId)) {
        cachedList.hot_ids.push(noteId);
        cachedList.cold_ids = cachedList.cold_ids.filter(id => id !== noteId);
        await cache.setCachedNotesList(env, userId, cachedList);
      }
    }
  } catch (_) {}

  return { success: result.meta?.changes > 0 };
};

// ==============================================
// 删除笔记
// ==============================================

/**
 * 删除笔记
 * 从 D1 删除 + 清除 KV 缓存
 * 
 * @param {Object} env - Workers 环境变量
 * @param {string} noteId - 笔记 ID
 * @param {string} userId - 用户 ID
 * @returns {Promise<Object>} 删除结果
 */
export const deleteNote = async (env, noteId, userId) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "DELETE FROM notes WHERE id = ? AND user_id = ?"
  ).bind(noteId, userId).run();

  // 清除 KV 缓存（异步，不阻塞）
  try {
    await cache.deleteCachedHotNote(env, userId, noteId);
    // 重建列表缓存
    rebuildNotesListCache(env, userId).catch(() => {});
  } catch (_) {}

  return { success: result.meta?.changes > 0 };
};