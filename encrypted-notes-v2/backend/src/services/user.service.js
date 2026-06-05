// user.service.js v2.0.0
/**
 * 用户业务逻辑层
 * 从原始 worker.js 提取的用户相关核心逻辑
 * 处理密钥注册、验证、恢复码管理
 */

import { getDB } from "../config/database.js";
import { ERRORS } from "../utils/error.js";

/**
 * 用户注册
 * 存储公钥和恢复码哈希
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥
 * @param {string} recoveryCodeHash - 恢复码哈希
 * @returns {Promise<Object>} 注册结果
 */
export const registerUser = async (env, publicKey, recoveryCodeHash) => {
  const DB = getDB(env);

  // 检查是否已注册
  const existing = await DB.prepare("SELECT public_key FROM users WHERE public_key = ?").bind(publicKey).first();

  if (existing) {
    throw { type: ERRORS.KEY_EXISTS };
  }

  // 插入新用户
  await DB.prepare("INSERT INTO users (public_key, recovery_code_hash) VALUES (?, ?)").bind(publicKey, recoveryCodeHash).run();

  return { success: true };
};

/**
 * 用户登录（验证密钥）
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥
 * @returns {Promise<Object>} 登录结果，包含 userId
 */
export const loginUser = async (env, publicKey) => {
  const DB = getDB(env);

  const user = await DB.prepare("SELECT id FROM users WHERE public_key = ?").bind(publicKey).first();

  if (!user) {
    throw { type: ERRORS.USER_NOT_FOUND };
  }

  return { userId: user.id };
};

/**
 * 登录或注册
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥
 * @param {string} recoveryCodeHash - 恢复码哈希
 * @returns {Promise<Object>} 结果
 */
/**
 * 用户恢复
 * 通过恢复码重置公钥
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥
 * @param {string} recoveryCodeHash - 恢复码哈希
 * @returns {Promise<Object>} 恢复结果
 */
export const recoverUser = async (env, publicKey, recoveryCodeHash) => {
  const DB = getDB(env);

  // 通过恢复码哈希查找用户
  const user = await DB.prepare("SELECT id FROM users WHERE recovery_code_hash = ?").bind(recoveryCodeHash).first();

  if (!user) {
    throw { type: ERRORS.INVALID_RECOVERY_CODE };
  }

  // 更新用户公钥
  await DB.prepare("UPDATE users SET public_key = ? WHERE id = ?").bind(publicKey, user.id).run();

  return { success: true };
};

/**
 * 登录或注册
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥
 * @param {string} recoveryCodeHash - 恢复码哈希
 * @returns {Promise<Object>} 结果
 */
export const loginOrRegister = async (env, publicKey, recoveryCodeHash) => {
  try {
    // 首先尝试登录用户
    await loginUser(env, publicKey);

    return { success: true };
  } catch (error) {
    if (error.type && error.type === ERRORS.USER_NOT_FOUND) {
      // 如果用户不存在，则注册新用户
      await registerUser(env, publicKey, recoveryCodeHash);

      return { success: true };
    }

    throw error;
  }
};