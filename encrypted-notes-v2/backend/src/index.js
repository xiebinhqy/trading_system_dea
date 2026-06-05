// index.js v2.1.0
/**
 * 应用入口文件
 * 整合所有路由，统一请求分发
 * 适配三环境配置（development/staging/production）
 */

import { handleCorsPreflight } from "./middleware/cors.js";
import { authenticateRequest } from "./middleware/auth.js";
import { handleUserRoute } from "./routes/user.routes.js";
import { handleNoteRoute } from "./routes/note.routes.js";
import { handleCategoryRoute } from "./routes/category.routes.js";
import { handleShareRoute } from "./routes/share.routes.js";
import { handleCompatRoute } from "./routes/compat.routes.js";
import { jsonError } from "./utils/response.js";
import { ERRORS } from "./utils/error.js";

/**
 * Cloudflare Workers 入口
 * 
 * 路由规则：
 * - /api/*  → Worker 后端逻辑（API 请求由 Worker 处理）
 * - 其他     → Assets 静态资源服务（由 wrangler 自动处理）
 * 
 * 注意：wrangler 的 [assets] 配置会自动处理所有静态文件请求，
 * 只有非静态文件的 API 请求才会进入 Worker 的 fetch 处理逻辑。
 * 
 * @param {Request} request - HTTP 请求对象
 * @param {Object} env - Workers 环境变量（包含 D1、KV 绑定）
 * @param {Object} ctx - Workers 执行上下文
 * @returns {Promise<Response>}
 */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // ==============================================
    // 兼容 v1 API 路由（经典版前端：/user/*, /notes, /note, /categories, /category, /share/*）
    // v1 路径不带 /api/ 前缀，直接映射到对应的兼容处理器
    // ==============================================
    if (pathname.startsWith("/user/") || pathname === "/notes" || pathname === "/note" ||
        pathname === "/categories" || pathname === "/category" || pathname.startsWith("/share/")) {
      const compatResult = await handleCompatRoute(request, env, url);
      if (compatResult) return compatResult;
    }

    // ==============================================
    // v2 API 路由处理（/api/* 前缀）
    // ==============================================
    if (!pathname.startsWith("/api/")) {
      return jsonError(ERRORS.NOT_FOUND.message, ERRORS.NOT_FOUND.status, env);
    }

    // ==============================================
    // API 路由处理
    // ==============================================

    // 处理 CORS 预检请求
    if (request.method === "OPTIONS") {
      return handleCorsPreflight(env);
    }

    // 路由分发
    try {
      // 认证路由（不需要 X-User-Id）
      if (pathname.startsWith("/api/auth/")) {
        return await handleUserRoute(request, env, url);
      }

      // 公开分享路由（不需要认证）
      if (pathname === "/api/shares/public") {
        return await handleShareRoute(request, env, url, null);
      }

      // 需要认证的路由
      const { userId, authResponse } = authenticateRequest(request, pathname, env);
      if (authResponse) {
        return authResponse;
      }

      // 笔记路由
      if (pathname.startsWith("/api/notes")) {
        return await handleNoteRoute(request, env, url, userId);
      }

      // 分类路由
      if (pathname.startsWith("/api/categories")) {
        return await handleCategoryRoute(request, env, url, userId);
      }

      // 分享路由
      if (pathname.startsWith("/api/shares")) {
        return await handleShareRoute(request, env, url, userId);
      }

      // 未匹配任何 API 路由
      return jsonError(ERRORS.NOT_FOUND.message, ERRORS.NOT_FOUND.status, env);
    } catch (error) {
      return jsonError("服务器内部错误", 500, env);
    }
  }
};