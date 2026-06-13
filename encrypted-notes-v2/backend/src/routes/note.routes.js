// note.routes.js v3.0.0
/**
 * 笔记路由
 * 只处理请求分发，不包含业务逻辑
 * 适配三环境配置
 * 
 * v3.0.0 变更：
 * - GET /api/notes 支持分页参数 ?page=1&limit=50&include_content=false
 * - 兼容旧版请求（无参数时自动设置默认分页）
 * - v1 兼容路由通过 compat.routes.js 内部添加分页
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
        return handleGetNotes(env, userId, url);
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
 * 获取笔记列表（支持分页）
 * GET /api/notes?page=1&limit=50&include_content=false
 * 
 * 参数说明：
 * - page: 页码（从1开始），默认1
 * - limit: 每页条数，默认50，最大200
 * - include_content: 是否包含内容，默认false（列表页不需要 content）
 * 
 * 向后兼容：
 * - 无参数时默认 page=1, limit=50
 * - 返回格式兼容旧版（但增加分页元数据）
 */
const handleGetNotes = async (env, userId, url) => {
  try {
    // 解析分页参数
    const page = parseInt(url.searchParams.get("page")) || 1;
    const limit = parseInt(url.searchParams.get("limit")) || 50;
    const includeContent = url.searchParams.get("include_content") === "true";

    const result = await noteService.getNotes(env, userId, {
      page,
      limit,
      includeContent
    });

    // 返回格式兼容旧版：直接返回 notes 数组，但增加分页元数据
    return jsonSuccess({
      notes: result.notes,
      total: result.total,
      page: result.page,
      limit: result.limit,
      hasMore: result.hasMore
    }, env);
  } catch (error) {
    console.error("[NOTE ROUTE] 获取笔记列表失败:", error.message, error.stack);
    return jsonError("获取笔记列表失败: " + (error.message || "未知错误"), 500, env);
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
 * Body: { title_cipher, ciphertext, category_cipher, tags_cipher }
 * 数据端对端加密，服务器只存储不解密
 */
const handleCreateNote = async (env, userId, body) => {
  try {
    const { id, title_cipher, ciphertext, category_cipher, tags_cipher } = body;
    const noteId = id || crypto.randomUUID();
    const result = await noteService.createNote(env, userId, noteId, title_cipher, ciphertext, category_cipher, tags_cipher);
    return jsonSuccess({ id: noteId, success: true }, env, 201);
  } catch (error) {
    return jsonError("创建笔记失败", 500, env);
  }
};

/**
 * 更新笔记
 * PUT /api/notes/:id
 * Body: { title_cipher, ciphertext, category_cipher, tags_cipher }
 * 数据端对端加密，服务器只存储不解密
 */
const handleUpdateNote = async (env, noteId, userId, body) => {
  try {
    const { title_cipher, ciphertext, category_cipher, tags_cipher } = body;
    const result = await noteService.updateNote(env, noteId, userId, title_cipher, ciphertext, category_cipher);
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