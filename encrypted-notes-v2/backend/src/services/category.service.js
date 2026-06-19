// category.service.js v2.0.0
/**
 * 分类业务逻辑层
 * 从原始 worker.js 提取的分类相关核心逻辑
 * 处理分类的增删改查
 */

import { getDB } from "../config/database.js";

/**
 * 获取用户所有分类
 * @param {Object} env - Workers 环境变量
 * @param {string} userId - 用户 ID
 * @returns {Promise<Array>} 分类列表
 */
export const getCategories = async (env, userId) => {
  const DB = getDB(env);

  const categories = await DB.prepare(
    "SELECT id, name, color FROM categories WHERE user_id = ? ORDER BY id"
  ).bind(userId).all();

  // 返回 name_cipher 字段名，与 v1 兼容路由保持一致
  // 数据库中 name 字段存储的是前端加密的密文
  return categories.results.map(cat => ({
    id: cat.id,
    name_cipher: cat.name || "",
    color: cat.color || ""
  }));
};

/**
 * 创建分类
 * @param {Object} env - Workers 环境变量
 * @param {string} userId - 用户 ID
 * @param {string} name - 分类名称
 * @param {string} color - 分类颜色
 * @returns {Promise<Object>} 创建结果
 */
export const createCategory = async (env, userId, name, color, categoryId) => {
  const DB = getDB(env);

  // 使用前端提供的 UUID，如果没有则生成一个
  const id = categoryId || crypto.randomUUID();
  
  // 先检查是否已存在相同 ID（防止前端重复提交）
  const existing = await DB.prepare(
    "SELECT id FROM categories WHERE id = ?"
  ).bind(id).first();
  
  if (existing) {
    // 已存在则更新
    await DB.prepare(
      "UPDATE categories SET name = ?, color = ? WHERE id = ?"
    ).bind(name, color || "", id).run();
    return { id: id, success: true };
  }
  
  await DB.prepare(
    "INSERT INTO categories (id, user_id, name, color) VALUES (?, ?, ?, ?)"
  ).bind(id, userId, name, color || "").run();

  return { id: id, success: true };
};

/**
 * 更新分类
 * @param {Object} env - Workers 环境变量
 * @param {string} categoryId - 分类 ID
 * @param {string} userId - 用户 ID
 * @param {string} name - 分类名称
 * @param {string} color - 分类颜色
 * @returns {Promise<Object>} 更新结果
 */
export const updateCategory = async (env, categoryId, userId, name, color) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "UPDATE categories SET name = ?, color = ? WHERE id = ? AND user_id = ?"
  ).bind(name, color, categoryId, userId).run();

  return { success: result.meta?.changes > 0 };
};

/**
 * 删除分类
 * @param {Object} env - Workers 环境变量
 * @param {string} categoryId - 分类 ID
 * @param {string} userId - 用户 ID
 * @returns {Promise<Object>} 删除结果
 */
export const deleteCategory = async (env, categoryId, userId) => {
  const DB = getDB(env);

  const result = await DB.prepare(
    "DELETE FROM categories WHERE id = ? AND user_id = ?"
  ).bind(categoryId, userId).run();

  return { success: result.meta?.changes > 0 };
};