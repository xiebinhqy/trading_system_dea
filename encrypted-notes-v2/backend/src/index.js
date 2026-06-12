// index.js v2.1.0
/**
 * 应用入口文件
 * 整合所有路由，统一请求分发
 * 适配三环境配置（development/staging/production）
 * 
 * 路由规则：
 * - /api/*  → Worker 后端 API 逻辑
 * - /user/, /notes, /note, /categories, /category, /share/ → v1 兼容 API
 * - /modern/* → 现代版前端页面
 * - /classic/* → 经典版前端页面
 * - /shared/* → 共享资源
 * - / → 现代版登录页（默认入口）
 * - /index.html → 现代版笔记主页面
 * - 其他 → 尝试从经典版加载（兼容旧链接）
 */

import { handleCorsPreflight } from "./middleware/cors.js";
import { authenticateRequest } from "./middleware/auth.js";
import { handleUserRoute } from "./routes/user.routes.js";
import { handleNoteRoute } from "./routes/note.routes.js";
import { handleCategoryRoute } from "./routes/category.routes.js";
import { handleShareRoute } from "./routes/share.routes.js";
import { handleCompatRoute } from "./routes/compat.routes.js";
import { handleCronRoute } from "./routes/cron.routes.js";
import { handleEventRoute } from "./routes/event.routes.js";
import { jsonError } from "./utils/response.js";
import { ERRORS } from "./utils/error.js";
import { ensureMigrations } from "./config/database.js";

/**
 * 前端静态资源路由
 * 将 URL 重写为正确的静态资源路径
 */
async function serveFrontend(request, env) {
  const url = new URL(request.url);
  let path = url.pathname;

  // 1) 现代版路由 - /modern/*
  if (path === '/modern') {
    url.pathname = '/modern/login.html';
    return env.ASSETS.fetch(url);
  }
  if (path.startsWith('/modern/')) {
    return env.ASSETS.fetch(request);
  }

  // 2) 经典版路由 - /classic/*
  if (path === '/classic') {
    url.pathname = '/classic/index.html';
    return env.ASSETS.fetch(url);
  }
  if (path.startsWith('/classic/')) {
    return env.ASSETS.fetch(request);
  }

  // 3) 共享资源
  if (path.startsWith('/shared/')) {
    return env.ASSETS.fetch(request);
  }

  // 4) 根路径 → 现代版登录页（默认入口）
  if (path === '/') {
    url.pathname = '/modern/login.html';
    return env.ASSETS.fetch(url);
  }

  // 5) 直接访问 /index.html → 现代版主页
  if (path === '/index.html') {
    url.pathname = '/modern/index.html';
    return env.ASSETS.fetch(url);
  }

  // 6) 其他资源尝试从经典版加载（兼容旧链接）
  let rewritePath = '/classic' + (path.startsWith('/') ? path : '/' + path);
  url.pathname = rewritePath;
  try {
    return await env.ASSETS.fetch(url);
  } catch (e) {
    return new Response('Not Found', { status: 404 });
  }
}

/**
 * Cloudflare Workers 入口
 */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    try {
      // ==============================================
      // 全局 CORS 预检请求处理
      // 所有跨域 OPTIONS 请求统一返回 CORS 头
      // （包括 v1 兼容路由和 v2 API 路由）
      // ==============================================
      if (request.method === "OPTIONS") {
        return handleCorsPreflight(env);
      }

      // ==============================================
      // 兼容 v1 API 路由（经典版前端）
      // v1 路径不带 /api/ 前缀
      // ==============================================
      if (pathname.startsWith("/user/") || pathname.startsWith("/notes/") || pathname.startsWith("/note/") || pathname === "/notes" || pathname === "/note" ||
          pathname.startsWith("/categories/") || pathname === "/categories" || pathname === "/category" || pathname.startsWith("/share/") || pathname === "/settings" || pathname === "/settings/") {
        // API 请求前确保数据库 schema 正确
        await ensureMigrations(env);
        const compatResult = await handleCompatRoute(request, env, url);
        if (compatResult) return compatResult;
      }

      // ==============================================
      // v2 API 路由处理（/api/* 前缀）
      // ==============================================
      if (pathname.startsWith("/api/")) {
        // API 请求前确保数据库 schema 正确
        await ensureMigrations(env);

        // Cron Job 路由（使用 CRON_SECRET 认证，不需要 X-User-Id）
        if (pathname.startsWith("/api/cron/")) {
          return await handleCronRoute(request, env, url);
        }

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
        if (authResponse) return authResponse;

        // 笔记路由
        if (pathname.startsWith("/api/notes")) {
          return await handleNoteRoute(request, env, url, userId);
        }

        // 分类路由
        if (pathname.startsWith("/api/categories")) {
          return await handleCategoryRoute(request, env, url, userId);
        }

        // 事件日志路由
        if (pathname === "/api/events") {
          return await handleEventRoute(request, env, url, userId);
        }

        // 分享路由
        if (pathname.startsWith("/api/shares")) {
          return await handleShareRoute(request, env, url, userId);
        }

        return jsonError(ERRORS.NOT_FOUND.message, ERRORS.NOT_FOUND.status, env);
      }

      // ==============================================
      // 非 API 请求 → 提供前端静态资源
      // ==============================================
      return serveFrontend(request, env);
    } catch (error) {
      // 记录详细错误信息
      console.error("API Error:", error.message, error.stack);
      return jsonError("服务器内部错误: " + (error.message || "未知错误"), 500, env);
    }
  }
};