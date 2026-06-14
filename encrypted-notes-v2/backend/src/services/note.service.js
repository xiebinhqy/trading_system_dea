// note.service.js v4.0.0
/**
 * 笔记业务逻辑层
 * 从原始 worker.js 提取的笔记相关核心逻辑
 * 处理笔记的增删改查
 * 所有数据端对端加密，服务器只存储不解密
 * 
 * v4.0.0 变更：
 * - 删除自动列名检测，固定使用 title/content/category/tags 列（与数据库一致）
 * - 外部输出统一使用 title_cipher/ciphertext/category_cipher/tags_cipher 字段名（v1 风格）
 * - 消除列名检测不一致导致的 "未命名笔记" 问题
 */

import { getDB } from "../config/database.js";
import { getPaginationDefaults } from "../config/constants.js";
import * as cache from "./cache.service.js";
import { rebuildNotesListCache, onNoteAccessed } from "./hot-cold.service.js";

// ✅ 固定列名映射：数据库存储使用 title/content/tags，对外输出使用 title_cipher/ciphertext/tags_cipher
const DB_COLUMNS = {
  title: 'title',
  content: 'content', 
  category: 'category',
  tags: 'tags'
};

// 笔记列表获取（核心！优先走 KV 缓存）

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
  const offset = (page - 1) * limit;
  const pageIds = allIds.slice(offset, offset + limit);

  const notes = pageIds.map(id => {
    const summary = notesMap[id];
    if (!summary) return null;
    return {
      id,
      title_cipher: summary.title_cipher || "",
      ciphertext: includeContent ? "" : undefined,
      category_cipher: summary.category_cipher || "",
      tags_cipher: summary.tags_cipher || "",
      updated_at: summary.updated_at,
      created_at: summary.created_at,
      revision_count: summary.revision_count || 1,
      is_hot: summary.is_hot || false
    };
  }).filter(Boolean);

  return { notes, total, page, limit, hasMore: offset + limit < total, fromCache: true };
}

/**
 * 从 D1 数据库读取笔记列表
 * 🚀 统一使用 title/content/category/tags 列（与数据库一致）
 * 🚀 返回时映射为 title_cipher/ciphertext/category_cipher/tags_cipher（与前端一致）
 */
async function getNotesFromD1(env, userId, page, limit, includeContent) {
  const DB = getDB(env);

  const countResult = await DB.prepare(
    "SELECT COUNT(*) as total FROM notes WHERE user_id = ? AND deleted_at IS NULL"
  ).bind(userId).first();
  const total = countResult?.total || 0;

  const offset = (page - 1) * limit;

  const selectFields = includeContent
    ? `id, ${DB_COLUMNS.title}, ${DB_COLUMNS.content}, ${DB_COLUMNS.category}, ${DB_COLUMNS.tags}, revision_count, updated_at, created_at, is_hot`
    : `id, ${DB_COLUMNS.title}, ${DB_COLUMNS.category}, ${DB_COLUMNS.tags}, revision_count, updated_at, created_at, is_hot`;

  const notes = await DB.prepare(
    `SELECT ${selectFields} FROM notes WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ? OFFSET ?`
  ).bind(userId, limit, offset).all();

  const result = notes.results.map(note => ({
    id: note.id,
    // 🔑 统一映射：数据库 title 列 → 前端 title_cipher 字段
    title_cipher: note[DB_COLUMNS.title] || "",
    ciphertext: includeContent ? (note[DB_COLUMNS.content] || "") : undefined,
    category_cipher: note[DB_COLUMNS.category] || "",
    tags_cipher: note[DB_COLUMNS.tags] || "",
    updated_at: new Date(note.updated_at).getTime(),
    created_at: new Date(note.created_at).getTime(),
    revision_count: note.revision_count || 1,
    is_hot: !!note.is_hot
  }));

  try {
    rebuildNotesListCache(env, userId).catch(() => {});
  } catch (_) {}

  return { notes: result, total, page, limit, hasMore: offset + limit < total, fromCache: false };
}

// ==============================================
// 获取单条笔记详情
// ==============================================

export const getNoteById = async (env, noteId, userId) => {
  try {
    // ===== 策略 1: 尝试从 KV 获取热笔记 =====
    const hotNote = await cache.getCachedHotNote(env, userId, noteId);
    if (hotNote) {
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

    // ===== 策略 2: 从 D1 读取 =====
    const DB = getDB(env);
    const note = await DB.prepare(
      `SELECT id, ${DB_COLUMNS.title}, ${DB_COLUMNS.content}, ${DB_COLUMNS.category}, ${DB_COLUMNS.tags}, updated_at FROM notes WHERE id = ? AND user_id = ?`
    ).bind(noteId, userId).first();

    if (!note) return null;

    return {
      id: note.id,
      title_cipher: note[DB_COLUMNS.title] || "",
      ciphertext: note[DB_COLUMNS.content] || "",
      category_cipher: note[DB_COLUMNS.category] || "",
      tags_cipher: note[DB_COLUMNS.tags] || "",
      updated_at: new Date(note.updated_at).getTime(),
      fromCache: false
    };
  } catch (error) {
    console.error("获取笔记详情失败:", error);
    const DB = getDB(env);
    const note = await DB.prepare(
      `SELECT id, ${DB_COLUMNS.title}, ${DB_COLUMNS.content}, ${DB_COLUMNS.category}, updated_at FROM notes WHERE id = ? AND user_id = ?`
    ).bind(noteId, userId).first();
    if (!note) return null;
    return {
      id: note.id,
      title_cipher: note[DB_COLUMNS.title] || "",
      ciphertext: note[DB_COLUMNS.content] || "",
      category_cipher: note[DB_COLUMNS.category] || "",
      updated_at: new Date(note.updated_at).getTime()
    };
  }
};

// ==============================================
// 创建笔记
// ==============================================

export const createNote = async (env, userId, noteId, title, content, category, tagsCipher) => {
  const DB = getDB(env);

  const now = new Date().toISOString();
  const result = await DB.prepare(
    `INSERT INTO notes (id, user_id, ${DB_COLUMNS.title}, ${DB_COLUMNS.content}, ${DB_COLUMNS.category}, ${DB_COLUMNS.tags}, revision_count, created_at, updated_at, is_hot, last_access_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 1, ?)`
  ).bind(noteId, userId, title, content, category || "", tagsCipher || "", now, now, now).run();

  if (noteId) {
    try {
      await cache.setCachedHotNote(env, userId, String(noteId), {
        id: String(noteId),
        title_cipher: title || "", ciphertext: content || "", category_cipher: category || "",
        updated_at: now, last_access_at: now
      });
      rebuildNotesListCache(env, userId).catch(() => {});
    } catch (_) {}
  }

  return { id: noteId, success: true };
};

// ==============================================
// 更新笔记
// ==============================================

export const updateNote = async (env, noteId, userId, title, content, category) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    `UPDATE notes SET ${DB_COLUMNS.title} = ?, ${DB_COLUMNS.content} = ?, ${DB_COLUMNS.category} = ?, updated_at = CURRENT_TIMESTAMP, last_access_at = CURRENT_TIMESTAMP, is_hot = 1 WHERE id = ? AND user_id = ?`
  ).bind(title, content, category, noteId, userId).run();

  try {
    await cache.setCachedHotNote(env, userId, noteId, {
      id: noteId, title_cipher: title || "", ciphertext: content || "", category_cipher: category || "",
      updated_at: new Date().toISOString(), last_access_at: new Date().toISOString()
    });

    const cachedList = await cache.getCachedNotesList(env, userId);
    if (cachedList && cachedList.notes && cachedList.notes[noteId]) {
      cachedList.notes[noteId].title_cipher = title || "";
      cachedList.notes[noteId].category_cipher = category || "";
      cachedList.notes[noteId].updated_at = Date.now();
      cachedList.notes[noteId].is_hot = true;
      await cache.setCachedNotesList(env, userId, cachedList);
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

export const deleteNote = async (env, noteId, userId) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "DELETE FROM notes WHERE id = ? AND user_id = ?"
  ).bind(noteId, userId).run();

  try {
    await cache.deleteCachedHotNote(env, userId, noteId);
    rebuildNotesListCache(env, userId).catch(() => {});
  } catch (_) {}

  return { success: result.meta?.changes > 0 };
};