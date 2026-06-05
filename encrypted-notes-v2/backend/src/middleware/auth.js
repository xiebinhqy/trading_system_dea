// auth.js v2.0.0
/**
 * 认证中间件
 * 从原始 worker.js 提取的权限校验逻辑
 * 验证 X-User-Id 请求头，分享路由除外
 */

import { jsonError } from "../utils/response.js";
import { ERRORS } from "../utils/error.js";

/**
 * 用户认证校验
 * 与原始 worker.js 中的权限校验逻辑完全一致
 * @param {Request} request - 原始请求对象
 * @param {string} pathname - URL 路径名
 * @returns {{ userId: string|null, authResponse: Response|null }}
 *  返回 { userId, authResponse }，若 authResponse 不为 null 则表示认证失败
 */
export const authenticateRequest = (request, pathname, env) => {
  const userId = request.headers.get("X-User-Id");

  // 未登录且非分享路由，返回 401
  if (!userId && !pathname.startsWith("/share/")) {
    return { userId: null, authResponse: jsonError(ERRORS.UNAUTHORIZED.message, ERRORS.UNAUTHORIZED.status, env) };
  }

  return { userId, authResponse: null };
};
