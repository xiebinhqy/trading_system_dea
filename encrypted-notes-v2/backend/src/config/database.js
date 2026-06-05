// database.js v2.0.0
/**
 * 数据库连接配置
 * 从原始 worker.js 提取的 D1 数据库初始化逻辑
 */

/**
 * 获取 D1 数据库实例
 * 在 Cloudflare Workers 环境中，env.DB 由 wrangler.toml 绑定注入
 * @param {Object} env - Workers 环境变量
 * @returns {D1Database} D1 数据库实例
 */
export const getDB = (env) => {
  return env.DB;
};