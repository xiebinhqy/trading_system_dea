// user.service.js v2.1.0
/**
 * 用户业务逻辑层
 * 从原始 worker.js 提取的用户相关核心逻辑
 * 处理密钥注册、验证、恢复码管理
 * 
 * 兼容 V1 表结构（key_hash / recovery_code）
 * 与 V2 表结构（public_key / recovery_code_hash）
 */

import { getDB } from "../config/database.js";
import { ERRORS } from "../utils/error.js";

/**
 * 检测当前数据库使用的表结构版本
 * 通过检查列名来判断是 V1 还是 V2 表结构
 */
const detectSchema = async (DB) => {
  try {
    // 尝试查询 V2 列名 public_key
    const result = await DB.prepare("SELECT public_key FROM users LIMIT 1").first();
    return 'v2';
  } catch (e) {
    // public_key 列不存在，说明是 V1 表结构
    return 'v1';
  }
};

/**
 * 用户注册
 * 存储公钥和恢复码哈希
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥（SHA-256 哈希）
 * @param {string} recoveryCodeHash - 恢复码哈希
 * @returns {Promise<Object>} 注册结果
 */
export const registerUser = async (env, publicKey, recoveryCodeHash) => {
  const DB = getDB(env);
  const schema = await detectSchema(DB);

  if (schema === 'v1') {
    // V1 表结构: key_hash, recovery_code, id TEXT
    const existing = await DB.prepare("SELECT key_hash FROM users WHERE key_hash = ?").bind(publicKey).first();
    if (existing) {
      throw { type: ERRORS.KEY_EXISTS };
    }
    // V1 使用 TEXT 类型 id，生成 UUID 格式
    const userId = crypto.randomUUID();
    const now = Date.now();
    await DB.prepare("INSERT INTO users (id, key_hash, recovery_code, created_at) VALUES (?, ?, ?, ?)")
      .bind(userId, publicKey, recoveryCodeHash, now).run();
  } else {
    // V2 表结构: public_key, recovery_code_hash, id INTEGER AUTOINCREMENT
    const existing = await DB.prepare("SELECT public_key FROM users WHERE public_key = ?").bind(publicKey).first();
    if (existing) {
      throw { type: ERRORS.KEY_EXISTS };
    }
    await DB.prepare("INSERT INTO users (public_key, recovery_code_hash) VALUES (?, ?)")
      .bind(publicKey, recoveryCodeHash).run();
  }

  return { success: true };
};

/**
 * 用户登录（验证密钥）
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 用户公钥（SHA-256 哈希）
 * @returns {Promise<Object>} 登录结果，包含 userId
 */
export const loginUser = async (env, publicKey) => {
  const DB = getDB(env);
  const schema = await detectSchema(DB);

  let user;
  if (schema === 'v1') {
    user = await DB.prepare("SELECT id FROM users WHERE key_hash = ?").bind(publicKey).first();
  } else {
    user = await DB.prepare("SELECT id FROM users WHERE public_key = ?").bind(publicKey).first();
  }

  if (!user) {
    throw { type: ERRORS.USER_NOT_FOUND };
  }

  return { userId: user.id };
};

/**
 * 用户恢复
 * 通过恢复码重置公钥
 * @param {Object} env - Workers 环境变量
 * @param {string} publicKey - 新用户公钥
 * @param {string} recoveryCodeHash - 恢复码哈希
 * @returns {Promise<Object>} 恢复结果
 */
export const recoverUser = async (env, publicKey, recoveryCodeHash) => {
  const DB = getDB(env);
  const schema = await detectSchema(DB);

  let user;
  if (schema === 'v1') {
    user = await DB.prepare("SELECT id FROM users WHERE recovery_code = ?").bind(recoveryCodeHash).first();
    if (!user) {
      throw { type: ERRORS.INVALID_RECOVERY_CODE };
    }
    await DB.prepare("UPDATE users SET key_hash = ? WHERE id = ?").bind(publicKey, user.id).run();
  } else {
    user = await DB.prepare("SELECT id FROM users WHERE recovery_code_hash = ?").bind(recoveryCodeHash).first();
    if (!user) {
      throw { type: ERRORS.INVALID_RECOVERY_CODE };
    }
    await DB.prepare("UPDATE users SET public_key = ? WHERE id = ?").bind(publicKey, user.id).run();
  }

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
    await loginUser(env, publicKey);
    return { success: true };
  } catch (error) {
    if (error.type && error.type === ERRORS.USER_NOT_FOUND) {
      await registerUser(env, publicKey, recoveryCodeHash);
      return { success: true };
    }
    throw error;
  }
};