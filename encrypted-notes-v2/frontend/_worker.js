// ============================================================
// 前端 Worker - 统一服务现代版 + 经典版
// 纯静态资源服务器，API 请求由前端 JS 直接调用后端 Worker
//
// 目录结构：
//   frontend/
//   ├── modern/      ← 现代版 UI（默认入口）
//   ├── classic/     ← 经典版 UI
//   └── shared/      ← 共享资源
//
// 访问路径：
//   /              → /modern/login.html（默认入口，现代版）
//   /modern/*      → modern/*（现代版）
//   /classic/*     → classic/*（经典版）
//   /shared/*      → shared/*（共享模块）
//   其他           → classic/*（兼容旧链接）
// ============================================================

export default {
  async fetch(request, env, ctx) {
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

    // 5) 其他资源尝试从经典版加载（兼容旧链接）
    let rewritePath = '/classic' + (path.startsWith('/') ? path : '/' + path);
    url.pathname = rewritePath;
    try {
      return await env.ASSETS.fetch(url);
    } catch (e) {
      return new Response('Not Found', { status: 404 });
    }
  }
};