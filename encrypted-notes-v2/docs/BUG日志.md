# 🐛 Encrypted Notes v2 — BUG 跟踪日志

> **每发现一个 BUG 立即在此记录，修复后更新状态。**
> 按时间倒序排列，最新的在最上面。

---

## BUG-008：保存成功后笔记不显示（标题/分类/笔记数不更新）
**状态：** 🔴 待修复
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞

### 现象
- 新建笔记保存成功（返回 200）
- 但笔记列表没有显示新笔记
- 总笔记数未更新
- 分类下拉框没有显示
- 编辑已有笔记时，分类信息丢失

### 根因分析（待确认）
预期：`createNoteV2` 创建的笔记，前端 `loadAll()` 重新拉取时应能显示。
可能原因：
1. `createNoteV2` 没有在 body 中传递 `id`，后端可能无法正确识别
2. 保存后 `clearAllCache()` + `loadAll()` 重新拉取时，后端 v2 API 返回格式与 `_decryptOneNote` 期望不匹配
3. 前端 `allNotes` 数组未正确更新

### 复现步骤
1. 登录现代版
2. 点击新建笔记，填写标题和内容
3. 点击保存按钮
4. 提示"笔记已保存"，但界面无变化

### 关联
- 与 BUG-001（catch报错）已分离，不属于同一问题
- 可能与 BUG-004（经典版保存失败）有共同根因（后端兼容逻辑）

---

## BUG-007：initLogManagerOverride 调用路径错误
**状态：** ✅ 已修复（commit `40e7fee`）
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞

### 现象
- 清空缓存后，页面白屏
- Console 报错：`DashboardUpdater.initLogManagerOverride is not a function`
- 实时日志：`ERROR 异步操作失败: DashboardUpdater.initLogManagerOverride is not a function`

### 根因
`EventManager.init()` 调用 `DashboardUpdater.initLogManagerOverride()`，但函数已被重构到 `EventLogger` 对象上。

### 修复方案
`DashboardUpdater.initLogManagerOverride()` → `EventLogger.initLogManagerOverride()`

### 验证
- ✅ 登录无 catch 报错
- ✅ 新建笔记能保存（返回 200）
- ⚠️ 保存后笔记不显示（见 BUG-008）

---

## BUG-006：createNote 缺少 id 字段导致 NOT NULL 报错
**状态：** ✅ 已修复（commit `d88d4f4`）
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞

### 现象
- 新建笔记保存时返回 500
- wrangler 日志：`NOT NULL constraint failed: notes.title_cipher`

### 根因
`note.service.js` 的 `createNote` INSERT 时缺少 `id` 字段（表定义 `id TEXT PRIMARY KEY` 不自增），且未传入 `tagsCipher`。`createNote` 函数签名缺少 `noteId` 和 `tagsCipher` 参数。

### 修复方案
1. `createNote` 新增 `noteId` 和 `tagsCipher` 参数
2. `note.routes.js` 从请求 body 获取 `id`，没有则用 `crypto.randomUUID()`
3. INSERT 语句包含 `id`、`tags` 字段

### 涉及文件
- `backend/src/services/note.service.js`
- `backend/src/routes/note.routes.js`

---

## BUG-005：版本历史表缺失 title/content 列
**状态：** ✅ 已修复（commit `d88d4f4`）
**发现时间：** 2026-06-14
**严重程度：** 🟡 中

### 现象
- 保存笔记时 wrangler 日志：`table note_versions has no column named title`

### 根因
`note_versions` 是旧版建表（只有 `title_cipher` 列），而 `version.service.js` 的 `ensureTableExists` 使用 `CREATE TABLE IF NOT EXISTS`，不会修改已存在的旧表。插入 `title`/`content` 列时 SQLite 报错。

### 修复方案
在 `ensureTableExists` 中新增 `ALTER TABLE ADD COLUMN` 逻辑来补列，静默忽略已存在的列。

### 涉及文件
- `backend/src/services/version.service.js`

---

## BUG-004：经典版保存笔记失败
**状态：** 🔴 待修复（规划在阶段二的 4.1）
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞（经典版用户）

### 现象
- 经典版（classic）新建/编辑笔记保存失败
- 分类功能正常（创建/编辑/删除）
- `compatSaveNote` 返回 500

### 根因（初步分析）
v1 兼容路由 `compatSaveNote` 中，`detectNotesSchema` 检测到 v2 表结构后，INSERT/UPDATE 使用了 v2 列名（`title`/`content`），但数据是加密后的密文 → 数据库约束或字段类型不匹配。

### 与 BUG-008 的关系
两者可能共享同一个根因：**后端兼容层对数据格式的处理不一致**。当前探测到 v2 表就按 v2 格式处理（明文），但前端发送的是加密数据（v1 格式）。

---

## BUG-003：EventLogger.log 与 LogManager 覆盖形成递归崩溃
**状态：** ✅ 已修复（commit `40e7fee`）
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞

### 现象
- 登录后立即崩溃
- Console 报错：`Cannot read properties of undefined (reading 'catch')`
- 实时日志：`ERROR 数据加载失败: Cannot read properties of undefined (reading 'catch')`

### 根因
`initLogManagerOverride` 覆盖 `LogManager.error/info/success` 后，在其中调用 `EventLogger.log`。但 `EventLogger.log` 内部（第174行）又调用了 `LogManager.info`。这就形成了：
```
LogManager.error → EventLogger.log → LogManager.info → EventLogger.log → ... 无限递归
```

### 修复方案
重构 `initLogManagerOverride`，不走 `EventLogger.log`，改用 `_pushEvent()` 直接构造 entry 并推送（跳过了 `LogManager.info` 调用）。

### 涉及文件
- `frontend/modern/js/app.js` — `EventLogger.initLogManagerOverride()`

---

## BUG-002：decryptCategories 缺少数组类型检查和 .catch 保护
**状态：** ✅ 已修复（commit `68f2cf8`）
**发现时间：** 2026-06-14
**严重程度：** 🔴 阻塞

### 现象
- 登录后加载数据失败
- `decrypt(String(cat.name_cipher), masterKey)` 中 `cat` 可能为 null/undefined
- 后端返回的分类格式可能是 `{ categories: [...] }` 而非直接数组

### 修复方案
1. 检查 `rawCategories` 是否为 falsy
2. `Array.isArray` 判断，不是则尝试取 `.categories` 或 `.data`
3. 每个 `decrypt` 调用添加 `.catch(() => '')` 兜底

### 涉及文件
- `frontend/modern/js/app.js` — `DataLoader.decryptCategories()`

---

## BUG-001：API 请求未添加网络错误兜底
**状态：** ✅ 已修复（commit `68f2cf8`）
**发现时间：** 2026-06-14
**严重程度：** 🟡 中

### 现象
- 网络不稳定时 fetch 请求直接抛异常
- 前端 `res.ok` 判断前未做 `fetch` 本身的异常处理

### 修复方案
所有 API 函数（`saveNote`、`createNoteV2`、`updateNoteV2`）添加 `.catch(e => {...})`，返回 mock Response 避免崩溃。

### 涉及文件
- `frontend/shared/api/note.api.js`

---

## 📊 统计

| 优先级 | 状态 | 数量 |
|--------|------|------|
| 🔴 阻塞待修复 | 未开始 | 2（BUG-004、BUG-008） |
| ✅ 已修复 | 已验证 | 6（BUG-001~003、BUG-005~007） |

---

> **使用方式：**
> - 发现 BUG → 创建新条目（编号递增）
> - 修复完成后 → 更新状态为 ✅，注明 commit
> - 需要决策 → 在根因分析中标注"待确认"，找用户讨论