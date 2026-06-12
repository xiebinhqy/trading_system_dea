// api/index.js - API 模块统一导出入口
/**
 * 统一导出所有 API 函数
 * 定义默认 API_BASE 地址
 * 
 * 模块划分：
 * - user.api.js → 用户认证（登录/注册/重置密码）
 * - note.api.js → 笔记 + 分类 + 分享（CRUD 操作）
 */

// 默认 API 服务器地址
// 自动检测环境：
// - localhost/127.0.0.1 → 本地 API (http://localhost:8787)
// - test 子域名 → 测试环境 API (https://apitest.dee.us.kg)
// - 其他 → 生产环境 API (https://api.dee.us.kg)
const getApiBase = () => {
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1") {
    return `http://${host}:8787`;
  }
  // 检测是否为测试环境（包含 'test' 的域名视为测试环境）
  if (host.includes("test")) {
    return "https://apitest.dee.us.kg";
  }
  return "https://api.dee.us.kg";
};
export const API_BASE = getApiBase();

// 导出所有用户认证 API
export {
  loginUser,
  registerUser,
  resetPassword
} from "./user.api.js";

// 导出所有笔记/分类/分享 API
export {
  // 笔记
  fetchNotes,
  fetchNotesPaginated,    // v2 分页获取
  fetchNoteById,          // v2 获取单条
  saveNote,
  deleteNote,
  batchDeleteNotes,
  // 回收站
  fetchTrashNotes,
  restoreNote,
  permanentDeleteNote,
  clearTrash,
  // 分类
  fetchCategories,
  saveCategory,
  removeCategory,
  // 分享
  createShareLink,
  fetchShareByKey
} from "./note.api.js";
