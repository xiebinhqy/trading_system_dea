// ============================================================
// 版本切换工具 - 经典版 / 新UI 互跳
// 自动适应本地开发和生产环境
// ============================================================

/**
 * 检测当前环境并返回正确的版本切换 URL
 * @param {'modern'|'classic'} targetVersion - 目标版本
 * @param {'login'|'app'} page - 目标页面
 * @returns {string} 完整的切换 URL
 */
function getSwitchUrl(targetVersion, page = 'login') {
  const host = window.location.hostname;
  const port = window.location.port;
  const isLocal = host === 'localhost' || host === '127.0.0.1';

  // 本地开发：用 python http.server 从 frontend/ 父目录启动
  if (isLocal) {
    // 默认从 g:/hexol-blog/encrypted-notes-v2/ 启动
    // 需要启动一个静态服务器，例如从项目根目录运行 python 或 npx serve
    const base = port ? `http://${host}:${port}` : `http://${host}:3000`;
    if (targetVersion === 'modern') {
      return `${base}/frontend/modern/${page === 'login' ? 'login.html' : 'index.html'}`;
    } else {
      return `${base}/frontend/classic/index.html${page === 'login' ? '#login' : ''}`;
    }
  }

  // 生产环境 / 测试环境
  // 经典版在根路径，新UI在 /modern 子路径
  const origin = window.location.origin;
  if (targetVersion === 'modern') {
    return `${origin}/modern/${page === 'login' ? 'login.html' : 'index.html'}`;
  } else {
    return `${origin}/index.html${page === 'login' ? '#login' : ''}`;
  }
}