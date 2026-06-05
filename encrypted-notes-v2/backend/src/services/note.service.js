// note.service.js v2.0.0
/**
 * 笔记业务逻辑层
 * 从原始 worker.js 提取的笔记相关核心逻辑
 * 处理笔记的增删改查
 */

import { getDB } from "../config/database.js";

/**
 * 获取用户所有笔记
 * @param {Object} env - Workers 环境变量
 * @param {string} userId - 用户 ID
 * @returns {Promise<Array>} 笔记列表
 */
export const getNotes = async (env, userId) => {
  const DB = getDB(env);

  const notes = await DB.prepare(
    "SELECT id, title, updated_at, category FROM notes WHERE user_id = ? ORDER BY updated_at DESC"
  ).bind(userId).all();

  return notes.results;
};

/**
 * 获取单个笔记详情
 * @param {Object} env - Workers 环境变量
 * @param {string} noteId - 笔记 ID
 * @param {string} userId - 用户 ID
 * @returns {Promise<Object>} 笔记内容
 */
export const getNoteById = async (env, noteId, userId) => {
  const DB = getDB(env);

  const note = await DB.prepare(
    "SELECT id, title, content, category, updated_at FROM notes WHERE id = ? AND user_id = ?"
  ).bind(noteId, userId).first();

  return note;
};

/**
 * 创建笔记
 * @param {Object} env - Workers 环境变量
 * @param {string} userId - 用户 ID
 * @param {string} title - 笔记标题（加密）
 * @param {string} content - 笔记内容（加密）
 * @param {string} category - 分类
 * @returns {Promise<Object>} 创建结果
 */
export const createNote = async (env, userId, title, content, category) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "INSERT INTO notes (user_id, title, content, category) VALUES (?, ?, ?, ?)"
  ).bind(userId, title, content, category || "").run();

  return { id: result.meta?.last_row_id, success: true };
};

/**
 * 更新笔记
 * @param {Object} env - Workers 环境变量
 * @param {string} noteId - 笔记 ID
 * @param {string} userId - 用户 ID
 * @param {string} title - 笔记标题（加密）
 * @param {string} content - 笔记内容（加密）
 * @param {string} category - 分类
 * @returns {Promise<Object>} 更新结果
 */
export const updateNote = async (env, noteId, userId, title, content, category) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "UPDATE notes SET title = ?, content = ?, category = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?"
  ).bind(title, content, category, noteId, userId).run();

  return { success: result.meta?.changes > 0 };
};

/**
 * 删除笔记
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

  return { success: result.meta?.changes > 0 };
};