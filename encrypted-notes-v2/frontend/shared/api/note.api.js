// note.api.js - 笔记 API ⚠️ 保持原始请求路径、参数、请求头完全不变
/**
 * 笔记相关 API 调用
 * 从原始 index.html 精确提取
 * 
 * 所有请求路径、参数、请求头与原始代码完全一致
 * - GET /notes → 获取笔记列表
 * - POST /note → 创建/更新笔记
 * - DELETE /note → 永久删除笔记（清空回收站用）
 * 
 * v2 新 API（现代版前端用）：
 * - GET /api/notes?page=1&limit=50 → 分页获取笔记列表
 * - GET /api/notes/:id → 获取单条笔记详情
 */

/**
 * 获取用户所有笔记列表（v1 兼容）
 * GET /notes
 * Headers: { X-User-Id }
 */
export async function fetchNotes(apiBase, userId) {
  const res = await fetch(`${apiBase}/notes`, {
    headers: { 'X-User-Id': userId }
  });
  return res;
}

/**
 * 分页获取笔记列表（v2 新 API）
 * GET /api/notes?page=1&limit=50&include_content=false
 * 响应格式：{ notes: [...], total, page, limit, hasMore }
 * 
 * @param {string} apiBase - API 基础地址
 * @param {string} userId - 用户 ID
 * @param {Object} [options] - 分页选项
 * @param {number} [options.page=1] - 页码
 * @param {number} [options.limit=50] - 每页条数
 * @param {boolean} [options.includeContent=false] - 是否包含正文内容
 * @returns {Promise<Response>}
 */
export async function fetchNotesPaginated(apiBase, userId, options = {}) {
  const page = options.page || 1;
  const limit = options.limit || 50;
  const includeContent = options.includeContent || false;
  
  const params = new URLSearchParams({
    page,
    limit,
    include_content: includeContent
  });

  const res = await fetch(`${apiBase}/api/notes?${params}`, {
    headers: { 'X-User-Id': userId }
  });
  return res;
}

/**
 * 获取单条笔记详情（v2 新 API）
 * GET /api/notes/:id
 * 
 * @param {string} apiBase - API 基础地址
 * @param {string} userId - 用户 ID
 * @param {string} noteId - 笔记 ID
 * @returns {Promise<Response>}
 */
export async function fetchNoteById(apiBase, userId, noteId) {
  const res = await fetch(`${apiBase}/api/notes/${noteId}`, {
    headers: { 'X-User-Id': userId }
  });
  return res;
}

/**
 * 创建或更新笔记
 * POST /note
 * Headers: { Content-Type, X-User-Id }
 * Body: { id, title_cipher, ciphertext, category_cipher, tags_cipher }
 */
export async function saveNote(apiBase, userId, noteData) {
  const res = await fetch(`${apiBase}/note`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify(noteData)
  });
  return res;
}

/**
 * 永久删除笔记
 * DELETE /note
 * Headers: { Content-Type, X-User-Id }
 * Body: { id }
 */
export async function deleteNote(apiBase, userId, noteId) {
  const res = await fetch(`${apiBase}/note`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify({ id: noteId })
  });
  return res;
}

/**
 * 批量永久删除笔记（清空回收站）
 * DELETE /note (多次调用)
 */
export async function batchDeleteNotes(apiBase, userId, noteIds) {
  return Promise.all(
    noteIds.map(noteId =>
      fetch(`${apiBase}/note`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': userId
        },
        body: JSON.stringify({ id: noteId })
      })
    )
  );
}

// ==============================================
// 分类 API
// ==============================================

/**
 * 获取用户所有分类列表
 * GET /categories
 * Headers: { X-User-Id }
 */
export async function fetchCategories(apiBase, userId) {
  const res = await fetch(`${apiBase}/categories`, {
    headers: { 'X-User-Id': userId }
  });
  return res;
}

/**
 * 创建或更新分类
 * POST /category
 * Headers: { Content-Type, X-User-Id }
 * Body: { id, name_cipher }
 */
export async function saveCategory(apiBase, userId, categoryData) {
  const res = await fetch(`${apiBase}/category`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify(categoryData)
  });
  return res;
}

/**
 * 获取回收站笔记列表
 * GET /notes/trash
 */
export async function fetchTrashNotes(apiBase, userId) {
  const res = await fetch(`${apiBase}/notes/trash`, {
    headers: { 'X-User-Id': userId }
  });
  return res;
}

/**
 * 恢复回收站笔记
 * POST /note/restore
 * Body: { id }
 */
export async function restoreNote(apiBase, userId, noteId) {
  const res = await fetch(`${apiBase}/note/restore`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify({ id: noteId })
  });
  return res;
}

/**
 * 永久删除笔记
 * DELETE /note/permanent
 * Body: { id }
 */
export async function permanentDeleteNote(apiBase, userId, noteId) {
  const res = await fetch(`${apiBase}/note/permanent`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify({ id: noteId })
  });
  return res;
}

/**
 * 清空回收站
 * DELETE /notes/trash
 */
export async function clearTrash(apiBase, userId) {
  const res = await fetch(`${apiBase}/notes/trash`, {
    method: 'DELETE',
    headers: {
      'X-User-Id': userId
    }
  });
  return res;
}

/**
 * 删除分类
 * DELETE /category
 * Body: { id }
 */
export async function removeCategory(apiBase, userId, categoryId) {
  const res = await fetch(`${apiBase}/category`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify({ id: categoryId })
  });
  return res;
}

// ==============================================
// 分享 API
// ==============================================

/**
 * 创建分享链接
 * POST /share/create
 * Headers: { Content-Type, X-User-Id }
 * Body: { note_id, max_views, expires_in_hours }
 */
export async function createShareLink(apiBase, userId, shareData) {
  const res = await fetch(`${apiBase}/share/create`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify(shareData)
  });
  return res;
}

/**
 * 通过分享码获取分享内容（公开访问，无需认证）
 * GET /share/:shareKey
 */
export async function fetchShareByKey(apiBase, shareKey) {
  const res = await fetch(`${apiBase}/share/${shareKey}`);
  return res;
}