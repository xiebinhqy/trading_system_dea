// compat.routes.js v1.0.0
/**
 * 兼容路由层 - v1 API 到 v2 的桥接
 * 
 * 将经典版前端(v1)的 API 调用转换为 v2 后端格式：
 * 路径转换：
 *   /user/login          → /api/auth/login
 *   /user/register       → /api/auth/register
 *   /user/reset-password → /api/auth/recover
 *   /notes               → /api/notes (GET)
 *   /note                → /api/notes (POST) / /api/notes/:id (DELETE)
 *   /categories          → /api/categories (GET)
 *   /category            → /api/categories (POST) / /api/categories/:id (DELETE)
 *   /share/create        → /api/shares (POST)
 *   /share/:key          → /api/shares/:key (GET)
 * 
 * 数据格式转换：
 *   v1: { key_hash }           → v2: { publicKey }
 *   v1: { user_id }            → v2: { userId }
 *   v1: { id, title_cipher, ciphertext }  → v2: { title, content }
 *   v1: recovery_code          → v2: recoveryCodeHash
 */

import { getDB } from "../config/database.js";
import { ERRORS } from "../utils/error.js";
import { jsonSuccess, jsonError } from "../utils/response.js";

// ==============================================
// 认证兼容 - v1 /user/login, /user/register
// ==============================================

/**
 * v1 登录接口
 * POST /user/login
 * Body: { key_hash }  → v2: publicKey
 * 返回: { user_id }   → v2: { userId }
 */
async function compatLogin(request, env) {
  try {
    const body = await request.json();
    const publicKey = body.key_hash; // v1: key_hash = v2: publicKey
    
    const DB = getDB(env);
    const user = await DB.prepare(
      "SELECT id FROM users WHERE public_key = ?"
    ).bind(publicKey).first();

    if (!user) {
      return jsonError("用户未找到", 404, env);
    }

    return jsonSuccess({ user_id: user.id }, env); // v1 格式: user_id
  } catch (error) {
    return jsonError("登录失败", 500, env);
  }
}

/**
 * v1 注册接口
 * POST /user/register
 * Body: { key_hash }
 * 返回: { user_id, recovery_code }
 */
async function compatRegister(request, env) {
  try {
    const body = await request.json();
    const publicKey = body.key_hash;
    
    const DB = getDB(env);
    
    // 检查是否已注册
    const existing = await DB.prepare(
      "SELECT public_key FROM users WHERE public_key = ?"
    ).bind(publicKey).first();

    if (existing) {
      return jsonError("密钥已存在", 409, env);
    }

    // 生成恢复码
    const recoveryCode = generateRecoveryCode();
    const recoveryCodeHash = await sha256Hash(recoveryCode);

    // 插入新用户
    const result = await DB.prepare(
      "INSERT INTO users (public_key, recovery_code_hash) VALUES (?, ?)"
    ).bind(publicKey, recoveryCodeHash).run();

    return jsonSuccess({
      user_id: result.meta?.last_row_id,
      recovery_code: recoveryCode
    }, env);
  } catch (error) {
    return jsonError("注册失败", 500, env);
  }
}

/**
 * v1 重置密码接口
 * POST /user/reset-password
 * Body: { recovery_code, new_key_hash }
 * 返回: { new_recovery_code }
 */
async function compatResetPassword(request, env) {
  try {
    const body = await request.json();
    const recoveryCode = body.recovery_code;
    const newPublicKey = body.new_key_hash;
    const recoveryCodeHash = await sha256Hash(recoveryCode);

    const DB = getDB(env);

    // 查找匹配恢复码的用户
    const user = await DB.prepare(
      "SELECT id FROM users WHERE recovery_code_hash = ?"
    ).bind(recoveryCodeHash).first();

    if (!user) {
      return jsonError("无效恢复码", 400, env);
    }

    // 更新公钥并生成新恢复码
    const newRecoveryCode = generateRecoveryCode();
    const newRecoveryCodeHash = await sha256Hash(newRecoveryCode);

    await DB.prepare(
      "UPDATE users SET public_key = ?, recovery_code_hash = ? WHERE id = ?"
    ).bind(newPublicKey, newRecoveryCodeHash, user.id).run();

    return jsonSuccess({ new_recovery_code: newRecoveryCode }, env);
  } catch (error) {
    return jsonError("重置失败", 500, env);
  }
}

// ==============================================
// 笔记兼容
// ==============================================

/**
 * v1 获取笔记列表
 * GET /notes
 * Headers: X-User-Id
 */
async function compatGetNotes(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const DB = getDB(env);

    // 确保 tags 和 revision_count 列存在（兼容旧数据库表结构）
    try {
      await DB.prepare("ALTER TABLE notes ADD COLUMN tags TEXT DEFAULT ''").run();
    } catch (_) { /* 列已存在则忽略 */ }
    try {
      await DB.prepare("ALTER TABLE notes ADD COLUMN revision_count INTEGER DEFAULT 1").run();
    } catch (_) { /* 列已存在则忽略 */ }

    const notes = await DB.prepare(
      "SELECT id, title, content, category, tags, revision_count, updated_at, created_at FROM notes WHERE user_id = ? ORDER BY updated_at DESC"
    ).bind(userId).all();

    // 转换为 v1 格式（前端期望 title_cipher, ciphertext, category_cipher, tags_cipher 字段名）
    // 数据库中存储的 title/content/category/tags 本身就是前端加密后的密文
    const result = notes.results.map(note => ({
      id: note.id,
      title_cipher: note.title || "",
      ciphertext: note.content || "",
      category_cipher: note.category || "",
      tags_cipher: note.tags || "",
      updated_at: new Date(note.updated_at).getTime(),
      created_at: new Date(note.created_at).getTime(),
      revision_count: note.revision_count || 1
    }));

    return jsonSuccess(result, env);
  } catch (error) {
    return jsonError("获取笔记失败", 500, env);
  }
}

/**
 * v1 保存笔记（创建或更新）
 * POST /note
 * Body: { id, title_cipher, ciphertext, category_cipher, tags_cipher }
 */
async function compatSaveNote(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const body = await request.json();
    const noteId = body.id;
    const title = body.title_cipher || "";
    const content = body.ciphertext || "";
    const category = body.category_cipher || "";
    const tagsCipher = body.tags_cipher || "";

    const DB = getDB(env);

    // 确保 tags 和 revision_count 列存在（兼容旧数据库表结构）
    try {
      await DB.prepare("ALTER TABLE notes ADD COLUMN tags TEXT DEFAULT ''").run();
    } catch (_) { /* 列已存在则忽略 */ }
    try {
      await DB.prepare("ALTER TABLE notes ADD COLUMN revision_count INTEGER DEFAULT 1").run();
    } catch (_) { /* 列已存在则忽略 */ }

    // 检查笔记是否存在
    const existing = await DB.prepare(
      "SELECT id FROM notes WHERE id = ? AND user_id = ?"
    ).bind(noteId, userId).first();

    if (existing) {
      // 更新（包含 tags，递增修改次数）
      await DB.prepare(
        "UPDATE notes SET title = ?, content = ?, category = ?, tags = ?, revision_count = revision_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?"
      ).bind(title, content, category, tagsCipher, noteId, userId).run();
    } else {
      // 创建（包含 tags，初始修改次数为1）
      await DB.prepare(
        "INSERT INTO notes (id, user_id, title, content, category, tags, revision_count) VALUES (?, ?, ?, ?, ?, ?, 1)"
      ).bind(noteId, userId, title, content, category, tagsCipher).run();
    }

    return jsonSuccess({ success: true }, env);
  } catch (error) {
    return jsonError("保存失败", 500, env);
  }
}

/**
 * v1 删除笔记
 * DELETE /note
 * Body: { id }
 */
async function compatDeleteNote(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const body = await request.json();
    const noteId = body.id;

    const DB = getDB(env);
    await DB.prepare(
      "DELETE FROM notes WHERE id = ? AND user_id = ?"
    ).bind(noteId, userId).run();

    return jsonSuccess({ success: true }, env);
  } catch (error) {
    return jsonError("删除失败", 500, env);
  }
}

// ==============================================
// 分类兼容
// ==============================================

/**
 * v1 获取分类列表
 * GET /categories
 */
async function compatGetCategories(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const DB = getDB(env);
    const categories = await DB.prepare(
      "SELECT id, name, color FROM categories WHERE user_id = ? ORDER BY id"
    ).bind(userId).all();

    // 转换为 v1 格式（前端期望 name_cipher 字段名）
    const result = categories.results.map(cat => ({
      id: cat.id,
      name_cipher: cat.name || "",
      color: cat.color || ""
    }));

    return jsonSuccess(result, env);
  } catch (error) {
    return jsonError("获取分类失败", 500, env);
  }
}

/**
 * v1 保存分类
 * POST /category
 * Body: { id, name_cipher }
 */
async function compatSaveCategory(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const body = await request.json();
    const catId = body.id;
    const name = body.name_cipher || "";

    const DB = getDB(env);

    const existing = await DB.prepare(
      "SELECT id FROM categories WHERE id = ? AND user_id = ?"
    ).bind(catId, userId).first();

    if (existing) {
      await DB.prepare(
        "UPDATE categories SET name = ? WHERE id = ? AND user_id = ?"
      ).bind(name, catId, userId).run();
    } else {
      await DB.prepare(
        "INSERT INTO categories (id, user_id, name) VALUES (?, ?, ?)"
      ).bind(catId, userId, name).run();
    }

    return jsonSuccess({ success: true }, env);
  } catch (error) {
    return jsonError("保存分类失败", 500, env);
  }
}

/**
 * v1 删除分类
 * DELETE /category
 * Body: { id }
 */
async function compatDeleteCategory(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const body = await request.json();
    const catId = body.id;

    const DB = getDB(env);
    await DB.prepare(
      "DELETE FROM categories WHERE id = ? AND user_id = ?"
    ).bind(catId, userId).run();

    return jsonSuccess({ success: true }, env);
  } catch (error) {
    return jsonError("删除分类失败", 500, env);
  }
}

// ==============================================
// 分享兼容
// ==============================================

/**
 * v1 创建分享链接
 * POST /share/create
 * Body: { note_id, max_views, expires_in_hours }
 */
async function compatCreateShare(request, env) {
  try {
    const userId = request.headers.get("X-User-Id");
    if (!userId) return jsonError("未授权", 401, env);

    const body = await request.json();
    const noteId = body.note_id;
    const maxViews = body.max_views || 0;
    const expiresInHours = body.expires_in_hours || 0;

    // 检查笔记是否存在
    const DB = getDB(env);
    const note = await DB.prepare(
      "SELECT id FROM notes WHERE id = ? AND user_id = ?"
    ).bind(noteId, userId).first();

    if (!note) {
      return jsonError("笔记不存在", 404, env);
    }

    // 生成分享码
    const shareKey = crypto.randomUUID().replace(/-/g, "").substring(0, 16);
    const expiresAt = expiresInHours > 0 
      ? new Date(Date.now() + expiresInHours * 3600000).toISOString()
      : null;

    await DB.prepare(
      "INSERT INTO shares (id, note_id, user_id, max_views, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(shareKey, noteId, userId, maxViews, expiresAt).run();

    const shareUrl = `${env?.FRONTEND_DOMAIN || "https://api.dee.us.kg"}/share/${shareKey}`;

    return jsonSuccess({ share_url: shareUrl, share_key: shareKey }, env);
  } catch (error) {
    return jsonError("创建分享失败", 500, env);
  }
}

/**
 * v1 获取分享内容
 * GET /share/:key
 */
async function compatGetShare(request, env, key) {
  try {
    const DB = getDB(env);
    const share = await DB.prepare(
      "SELECT * FROM shares WHERE id = ?"
    ).bind(key).first();

    if (!share) {
      return jsonError("分享链接不存在", 404, env);
    }

    // 检查过期
    if (share.expires_at && new Date(share.expires_at) < new Date()) {
      return jsonError("分享链接已过期", 410, env);
    }

    // 检查次数
    if (share.max_views > 0 && share.view_count >= share.max_views) {
      return jsonError("分享链接已失效", 410, env);
    }

    // 获取笔记内容
    const note = await DB.prepare(
      "SELECT id, title, content, updated_at FROM notes WHERE id = ?"
    ).bind(share.note_id).first();

    if (!note) {
      return jsonError("笔记不存在", 404, env);
    }

    // 增加浏览次数
    await DB.prepare(
      "UPDATE shares SET view_count = view_count + 1 WHERE id = ?"
    ).bind(key).run();

    return jsonSuccess({
      title: note.title,
      content: note.content,
      updated_at: note.updated_at
    }, env);
  } catch (error) {
    return jsonError("获取分享失败", 500, env);
  }
}

// ==============================================
// 兼容路由总入口
// ==============================================

export const handleCompatRoute = async (request, env, url) => {
  const pathname = url.pathname;
  const method = request.method;

  try {
    switch (pathname) {
      // 认证
      case "/user/login":
        return await compatLogin(request, env);
      case "/user/register":
        return await compatRegister(request, env);
      case "/user/reset-password":
        return await compatResetPassword(request, env);

      // 笔记
      case "/notes":
        if (method === "GET") return await compatGetNotes(request, env);
        break;
      case "/note":
        if (method === "POST") return await compatSaveNote(request, env);
        if (method === "DELETE") return await compatDeleteNote(request, env);
        break;

      // 分类
      case "/categories":
        if (method === "GET") return await compatGetCategories(request, env);
        break;
      case "/category":
        if (method === "POST") return await compatSaveCategory(request, env);
        if (method === "DELETE") return await compatDeleteCategory(request, env);
        break;

      // 分享
      case "/share/create":
        if (method === "POST") return await compatCreateShare(request, env);
        break;
      default:
        // /share/:key
        if (pathname.startsWith("/share/") && method === "GET") {
          const key = pathname.split("/share/")[1];
          return await compatGetShare(request, env, key);
        }
        return null; // 不是兼容路由，返回 null
    }
  } catch (error) {
    return jsonError("内部错误", 500, env);
  }

  return null;
};

// ==============================================
// 工具函数
// ==============================================

function generateRecoveryCode() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (i < 3) code += "-";
  }
  return code;
}

async function sha256Hash(text) {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
}