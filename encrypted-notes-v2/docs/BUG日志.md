# 🐛 Encrypted Notes v2 — BUG 跟踪日志

> 每发现一个 BUG 立即在此记录，修复后更新状态。
> 按时间倒序排列，最新的在最上面。

---

## BUG-011：新用户登录时终端显示 ERROR（401 误报）
**状态：** ✅ 已修复（login.js + commit `d2fecd4`）
**发现时间：** 2026-06-14
**严重程度：** 🟡 体验问题（不影响功能）

### 现象
```
X [ERROR] Login error: { type: { message: '用户不存在', status: 401 } }
```
新用户首次登录时，后端返回 401（用户不存在），这是**正常的注册前置流程**，不应显示为 ERROR。

### 修复方案
- 前端 `login.js`：将 `loginRes.status === 401` 改为 `console.log`（非 ERROR），并同时处理 404
- 后端 `user.routes.js`：catch 块中检测 error.type.status === 401/404 时改用 `console.log`，仅非 401/404 才走 `console.error`

---

## BUG-010：Service Worker 响应 503（vertical_srp.gif）
**状态：** ⚪ 低优先级（第三方请求，非本应用）
**发现时间：** 2026-06-14
**严重程度：** ⚪ 低

### 现象
```
⚙ vertical_srp.gif  503  fetch  sw.js:80
```
Service Worker（`sw.js`）拦截了浏览器扩展发出的第三方请求（`vertical_srp.gif`），返回 503。

### 根因
浏览器扩展（如百度统计）向 `sw.js` 发起 fetch，`sw.js` 无法找到对应的缓存资源，返回 503。这是第三方流量，与本应用无关。

### 修复计划
归入 **阶段二 5.1**：修改 `sw.js`，对无法识别的请求走 `fetch()` 原生网络请求，而非返回 503。

---

## BUG-009：首次登录后仪表盘显示非零数据
**状态：** ⚪ 待确认
**发现时间：** 2026-06-14
**严重程度：** 🟡 体验问题

### 现象
新用户首次登录进入主页后，总笔记数、总分类数、总标签数不是显示 0，而是显示了其他数值。

### 根因（初步）
可能原因：
- IndexedDB 中存在上次测试残留的缓存数据
- `clearAllCache()` 没有被正确调用
- 或者 `allNotes` 数组在 `decryptNotes` 之后仍有默认值

### 修复计划
需确认：登录流程中是否清除了 IndexedDB 旧缓存。

---

## BUG-008：保存后笔记显示"未命名笔记"
**状态：** ✅ 已修复（核心方案A完成，多个 commit）
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞

### 现象
新建笔记保存后，打开"总笔记数"显示标题为"未命名笔记"，分类显示"未分类"。

### 根因
后端列名检测 `detectColumnConvention` 和 `detectNotesSchema` 两套逻辑可能不一致，导致写入和读取使用了不同的列名。

### 修复方案
- `note.service.js` v4.0.0：删除自动列名检测，固定使用 `title/content/category/tags` 列
- `compat.routes.js` v4.0.0：删除 v1/v2 分支，统一使用 title/content/category/tags
- `database.js` v10：首次启动自动创建核心表 + 旧列名迁移
- `login.js`：新增 id 字段到 noteBody（commit `03cbd5c`）
- `app.js`：新增 v2→v1 兼容 fallback（commit `0d93a41`）

---

## BUG-004~007（已修复）
（见之前版本记录）

---

## 📊 统计

| 优先级 | 状态 | 数量 |
|--------|------|------|
| ⚪ 低优先级 | 待修复（阶段二） | 1（BUG-010 sw.js） |
| 🟡 体验 | 待修复 | 1（BUG-009 首次登录数据） |
| ✅ 已修复 | 已验证 | 9（BUG-001~008, 011） |