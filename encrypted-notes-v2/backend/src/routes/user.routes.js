// user.routes.js v2.1.0
/**
 * 用户路由
 * 只处理请求分发，不包含业务逻辑
 * 适配三环境配置
 */

import { jsonSuccess, jsonError } from "../utils/response.js";
import { ERRORS } from "../utils/error.js";
import * as userService from "../services/user.service.js";

/**
 * 处理用户相关路由
 * @param {Request} request - 原始请求对象
 * @param {Object} env - Workers 环境变量
 * @param {URL} url - 解析后的 URL 对象
 * @returns {Promise<Response>}
 */
export const handleUserRoute = async (request, env, url) => {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return jsonError("无效的请求体", 400, env);
  }

  switch (url.pathname) {
    case "/api/auth/register":
      return handleRegister(env, body);
    case "/api/auth/login":
      return handleLogin(env, body);
    case "/api/auth/recover":
      return handleRecover(env, body);
    default:
      return jsonError(ERRORS.NOT_FOUND.message, ERRORS.NOT_FOUND.status, env);
  }
};

/**
 * 处理注册请求
 * POST /api/auth/register
 * Body: { publicKey, recoveryCodeHash }
 */
const handleRegister = async (env, body) => {
  try {
    const { publicKey, recoveryCodeHash } = body;
    if (!publicKey || !recoveryCodeHash) {
      return jsonError("缺少必填参数: publicKey 或 recoveryCodeHash", 400, env);
    }
    const result = await userService.registerUser(env, publicKey, recoveryCodeHash);
    return jsonSuccess(result, env);
  } catch (error) {
    console.error("Register error:", error);
    if (error.type) {
      return jsonError(error.type.message, error.type.status, env);
    }
    return jsonError("注册失败: " + (error.message || JSON.stringify(error)), 500, env);
  }
};

/**
 * 处理登录请求
 * POST /api/auth/login
 * Body: { publicKey }
 */
const handleLogin = async (env, body) => {
  try {
    const { publicKey } = body;
    if (!publicKey) {
      return jsonError("缺少必填参数: publicKey", 400, env);
    }
    const result = await userService.loginUser(env, publicKey);
    return jsonSuccess(result, env);
  } catch (error) {
    console.error("Login error:", error);
    if (error.type) {
      return jsonError(error.type.message, error.type.status, env);
    }
    return jsonError("登录失败: " + (error.message || JSON.stringify(error)), 500, env);
  }
};

/**
 * 处理恢复请求
 * POST /api/auth/recover
 * Body: { publicKey, recoveryCodeHash }
 */
const handleRecover = async (env, body) => {
  try {
    const { publicKey, recoveryCodeHash } = body;
    if (!publicKey || !recoveryCodeHash) {
      return jsonError("缺少必填参数: publicKey 或 recoveryCodeHash", 400, env);
    }
    const result = await userService.recoverUser(env, publicKey, recoveryCodeHash);
    return jsonSuccess(result, env);
  } catch (error) {
    console.error("Recover error:", error);
    if (error.type) {
      return jsonError(error.type.message, error.type.status, env);
    }
    return jsonError("恢复失败: " + (error.message || JSON.stringify(error)), 500, env);
  }
};