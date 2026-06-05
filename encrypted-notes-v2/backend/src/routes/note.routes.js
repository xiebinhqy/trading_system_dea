// note.routes.js v2.1.0
/**
 * 笔记路由
 * 只处理请求分发，不包含业务逻辑
 * 适配三环境配置
 */

import { jsonSuccess, jsonError } from "../utils/response.js";
import { ERRORS } from "../utils/error.js";
import * as noteService from "../services/note.service.js";

/**
 * 处理笔记相关路由
 * @param {Request} request - 原始请求对象
 * @param {Object} env - Workers 环境变量
 * @param {URL} url - 解析后的 URL 对象
 * @param {string} userId - 用户 ID
 * @returns {Promise<Response>}
 */
export const handleNoteRoute = async (request, env, url, userId) => {
  switch (url.pathname) {
    case "/api/notes":
      if (request.method === "GET") {
        return handleGetNotes(env, userId);
      } else if (request.method === "POST") {
        const body = await request.json();
        return handleCreateNote(env, userId, body);
      }
      break;
    default:
      // /api/notes/:id
      if (url.pathname.startsWith("/api/notes/") && request.method === "GET") {
        const noteId = url.pathname.split("/api/notes/")[1];
        return handleGetNote(env, noteId, userId);
      } else if (url.pathname.startsWith("/api/notes/") && request.method === "PUT") {
        const noteId = url.pathname.split("/api/notes/")[1];
        const body = await request.json();
        return handleUpdateNote(env, noteId, userId, body);
      } else if (url.pathname.startsWith("/api/notes/") && request.method === "DELETE") {
        const noteId = url.pathname.split("/api/notes/")[1];
        return handleDeleteNote(env, noteId, userId);
      }
      break;
  }

  return jsonError(ERRORS.NOT_FOUND.message, ERRORS.NOT_FOUND.status, env);
};

/**
 * 获取笔记列表
 * GET /api/notes
 */
const handleGetNotes = async (env, userId) => {
  try {
    const notes = await noteService.getNotes(env, userId);
    return jsonSuccess(notes, env);
  } catch (error) {
    return jsonError("获取笔记列表失败", 500, env);
  }
};

/**
 * 获取单个笔记
 * GET /api/notes/:id
 */
const handleGetNote = async (env, noteId, userId) => {
  try {
    const note = await noteService.getNoteById(env, noteId, userId);
    if (!note) {
      return jsonError("笔记不存在", 404, env);
    }
    return jsonSuccess(note, env);
  } catch (error) {
    return jsonError("获取笔记失败", 500, env);
  }
};

/**
 * 创建笔记
 * POST /api/notes
 * Body: { title, content, category }
 */
const handleCreateNote = async (env, userId, body) => {
  try {
    const { title, content, category } = body;
    const result = await noteService.createNote(env, userId, title, content, category);
    return jsonSuccess(result, env, 201);
  } catch (error) {
    return jsonError("创建笔记失败", 500, env);
  }
};

/**
 * 更新笔记
 * PUT /api/notes/:id
 * Body: { title, content, category }
 */
const handleUpdateNote = async (env, noteId, userId, body) => {
  try {
    const { title, content, category } = body;
    const result = await noteService.updateNote(env, noteId, userId, title, content, category);
    if (!result.success) {
      return jsonError("笔记不存在", 404, env);
    }
    return jsonSuccess(result, env);
  } catch (error) {
    return jsonError("更新笔记失败", 500, env);
  }
};

/**
 * 删除笔记
 * DELETE /api/notes/:id
 */
const handleDeleteNote = async (env, noteId, userId) => {
  try {
    const result = await noteService.deleteNote(env, noteId, userId);
    if (!result.success) {
      return jsonError("笔记不存在", 404, env);
    }
    return jsonSuccess(result, env);
  } catch (error) {
    return jsonError("删除笔记失败", 500, env);
  }
};