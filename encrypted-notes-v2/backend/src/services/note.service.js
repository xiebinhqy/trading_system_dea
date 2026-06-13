// note.service.js v3.0.1
/**
 * 笔记业务逻辑层
 * 从原始 worker.js 提取的笔记相关核心逻辑
 * 处理笔记的增删改查
 * 所有数据端对端加密，服务器只存储不解密
 * 
 * v3.0.1 变更：
 * - 兼容 v1 (title_cipher/ciphertext) 和 v2 (title/content) 两种列名约定
 * - 自动检测数据库中的列名约定
 */

import { getDB } from "../config/database.js";
import { getPaginationDefaults } from "../config/constants.js";
import * as cache from "./cache.service.js";
import { rebuildNotesListCache, onNoteAccessed } from "./hot-cold.service.js";

// ==============================================
// 列名检测缓存（每个环境首次请求时检测一次）
// ==============================================
let _columnConvention = null; // "v1" 或 "v2"

// v1 列名 (title_cipher, ciphertext, category_cipher, tags_cipher)
// v2 列名 (title, content, category, tags)
const COLUMN_MAP = {
  v1: { title: 'title_cipher', content: 'ciphertext', category: 'category_cipher', tags: 'tags_cipher' },
  v2: { title: 'title', content: 'content', category: 'category', tags: 'tags' }
};

async function detectColumnConvention(env) {
  if (_columnConvention) return _columnConvention;
  try {
    const DB = getDB(env);
    const columns = await DB.prepare("PRAGMA table_info(notes)").all();
    const columnNames = (columns.results || []).map(c => c.name);
    _columnConvention = columnNames.includes('title_cipher') ? 'v1' : 'v2';
    console.log(`[NOTE SERVICE] 数据库列名约定: ${_columnConvention}`);
  } catch (e) {
    _columnConvention = 'v2'; // 默认 v2
    console.error("[NOTE SERVICE] 列名检测失败，使用 v2 默认值:", e.message);
  }
  return _columnConvention;
}

function getColumns() {
  return COLUMN_MAP[_columnConvention || 'v2'];
}

// 笔记列表获取（核心！优先走 KV 缓存）

export const getNotes = async (env, userId, options = {}) => {
  const defaults = getPaginationDefaults();
  const page = options.page || defaults.page;
  const limit = Math.min(options.limit || defaults.limit, defaults.maxLimit);
  const includeContent = options.includeContent || false;

  // 首次请求时检测列名约定
  await detectColumnConvention(env);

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
 * 从 D1 数据库读取笔记列表（回退方案）
 */
async function getNotesFromD1(env, userId, page, limit, includeContent) {
  const DB = getDB(env);
  const cols = getColumns();

  const countResult = await DB.prepare(
    "SELECT COUNT(*) as total FROM notes WHERE user_id = ? AND deleted_at IS NULL"
  ).bind(userId).first();
  const total = countResult?.total || 0;

  const offset = (page - 1) * limit;

  const selectFields = includeContent
    ? `id, ${cols.title}, ${cols.content}, ${cols.category}, ${cols.tags}, revision_count, updated_at, created_at, is_hot`
    : `id, ${cols.title}, ${cols.category}, ${cols.tags}, revision_count, updated_at, created_at, is_hot`;

  const notes = await DB.prepare(
    `SELECT ${selectFields} FROM notes WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ? OFFSET ?`
  ).bind(userId, limit, offset).all();

  const result = notes.results.map(note => ({
    id: note.id,
    title_cipher: note[cols.title] || "",
    ciphertext: includeContent ? (note[cols.content] || "") : undefined,
    category_cipher: note[cols.category] || "",
    tags_cipher: note[cols.tags] || "",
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
  const cols = getColumns();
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
    const selectFields = `id, ${cols.title}, ${cols.content}, ${cols.category}, updated_at`;
    const note = await DB.prepare(
      `SELECT ${selectFields} FROM notes WHERE id = ? AND user_id = ?`
    ).bind(noteId, userId).first();

    if (!note) return null;

    try {
      onNoteAccessed(env, userId, noteId, {
        id: noteId, title: note[cols.title], content: note[cols.content],
        category: note[cols.category], updated_at: note.updated_at
      }).catch(() => {});
    } catch (_) {}

    return {
      id: note.id,
      title_cipher: note[cols.title] || "",
      ciphertext: note[cols.content] || "",
      category_cipher: note[cols.category] || "",
      updated_at: new Date(note.updated_at).getTime(),
      fromCache: false
    };
  } catch (error) {
    console.error("获取笔记详情失败:", error);
    const DB = getDB(env);
    const selectFields = `id, ${cols.title}, ${cols.content}, ${cols.category}, updated_at`;
    const note = await DB.prepare(
      `SELECT ${selectFields} FROM notes WHERE id = ? AND user_id = ?`
    ).bind(noteId, userId).first();
    if (!note) return null;
    return {
      id: note.id,
      title_cipher: note[cols.title] || "",
      ciphertext: note[cols.content] || "",
      category_cipher: note[cols.category] || "",
      updated_at: new Date(note.updated_at).getTime()
    };
  }
};

// ==============================================
// 创建笔记
// ==============================================

export const createNote = async (env, userId, noteId, title, content, category, tagsCipher) => {
  const DB = getDB(env);
  const cols = getColumns();

  const now = new Date().toISOString();
  const result = await DB.prepare(
    `INSERT INTO notes (id, user_id, ${cols.title}, ${cols.content}, ${cols.category}, ${cols.tags}, revision_count, created_at, updated_at, is_hot, last_access_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 1, ?)`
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
  const cols = getColumns();

  const result = await DB.prepare(
    `UPDATE notes SET ${cols.title} = ?, ${cols.content} = ?, ${cols.category} = ?, updated_at = CURRENT_TIMESTAMP, last_access_at = CURRENT_TIMESTAMP, is_hot = 1 WHERE id = ? AND user_id = ?`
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