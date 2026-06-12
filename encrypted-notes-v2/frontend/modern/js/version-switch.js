// ============================================================
// 版本切换工具 - 经典版 / 新UI 互跳
// 适配本地 wrangler dev + 生产环境
//
// 本地开发（两个终端）：
//   Terminal 1: cd backend && wrangler dev --port 8787  (API + 经典版)
//   Terminal 2: cd frontend/modern && wrangler dev --port 8790 (新UI)
//
// 生产环境：
//   经典版: https://notes.dee.us.kg
//   新UI:  https://modern-notes.dee.us.kg (独立部署)
// ============================================================

function getSwitchUrl(targetVersion, page = 'login') {
  const host = window.location.hostname;
  const port = window.location.port;
  
  // 本地开发：通过端口区分
  if (host === 'localhost' || host === '127.0.0.1') {
    if (targetVersion === 'modern') {
      // 新UI在端口 8790
      const modernPort = port === '8790' ? port : '8790';
      return `http://${host}:${modernPort}/${page === 'login' ? 'login.html' : 'index.html'}`;
    } else {
      // 经典版在端口 8787
      const classicPort = port === '8787' ? port : '8787';
      return `http://${host}:${classicPort}/`;
    }
  }
  
  // 生产环境
  const origin = window.location.origin;
  if (targetVersion === 'modern') {
    // 新UI独立部署
    return `https://modern-notes.dee.us.kg/${page === 'login' ? 'login.html' : 'index.html'}`;
  } else {
    return `https://notes.dee.us.kg/`;
  }
}