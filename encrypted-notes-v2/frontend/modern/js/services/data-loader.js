// services/data-loader.js — 数据加载层
'use strict';

import { decrypt, encrypt } from "../../../shared/crypto/index.js";
import { API_BASE, fetchNotesPaginated, fetchCategories, fetchNoteById } from "../../../shared/api/index.js";
import { getCachedNotes, setCachedNotes, getCachedCategories, setCachedCategories } from "../../../shared/utils/note-cache.js";
import AppState from "../core/state.js";
import { Utils } from "../core/utils.js";

// 按需导入以避免循环依赖（由 app.js 注入）
let _eventLogger = null;
let _toastManager = null;
let _logManager = null;
let _dashboardUpdater = null;
let _sidebarManager = null;
let _chartManager = null;
let _autoLockManager = null;
let _loadingOverlay = null;

export function injectDeps(deps) {
  _eventLogger = deps.eventLogger;
  _toastManager = deps.toastManager;
  _logManager = deps.logManager;
  _dashboardUpdater = deps.dashboardUpdater;
  _sidebarManager = deps.sidebarManager;
  _chartManager = deps.chartManager;
  _autoLockManager = deps.autoLockManager;
  _loadingOverlay = deps.loadingOverlay;
}

export const DataLoader = {
  async loadAll() {
    const state = AppState;
    state.userId = sessionStorage.getItem('userId') || "";
    state.masterKey = sessionStorage.getItem('masterKey') || "";
    if (!state.userId || !state.masterKey) { 
      _toastManager.show('请先登录', 'error'); 
      _logManager.error('未检测到登录状态'); 
      _loadingOverlay.hide();
      return; 
    }
    if (sessionStorage.getItem('isLocked') === 'true') {
      _autoLockManager._immediateLock();
      _loadingOverlay.hide();
      return;
    }

    let hasCache = false;
    try {
      const [cachedNotes, cachedCategories] = await Promise.all([
        getCachedNotes(), getCachedCategories()
      ]);
      if (cachedNotes && cachedNotes.length > 0 && cachedCategories) {
        state.allCategories = cachedCategories;
        state.allNotes = cachedNotes;
        hasCache = true;
        _logManager.info(`从缓存恢复 ${state.allNotes.length} 篇笔记, ${state.allCategories.length} 个分类`);
      }
    } catch (e) {
      console.warn('读取 IndexedDB 缓存失败:', e);
    }

    if (hasCache) {
      _dashboardUpdater.updateStats();
      _dashboardUpdater.updateRecentUpdates();
      _dashboardUpdater.updateRecentActivity();
      if (_chartManager) _chartManager.updateCategoryPieChart();
      if (_chartManager) _chartManager.updateTrendChart();
      if (_chartManager) _chartManager.initDashboardCharts();
      _sidebarManager.renderCategories();
    } else {
      _loadingOverlay.show('正在连接服务器', '正在获取您的笔记数据...');
    }

    try {
      if (!hasCache) _loadingOverlay.show('正在请求数据', '正在从后端获取笔记和分类列表...');
      
      const [notesRes, categoriesRes] = await Promise.all([
        fetchNotesPaginated(API_BASE, state.userId, { page: 1, limit: 500, includeContent: false }),
        fetchCategories(API_BASE, state.userId)
      ]);
      
      if (!notesRes.ok) throw new Error('获取笔记失败: ' + notesRes.status);
      if (!categoriesRes.ok) throw new Error('获取分类失败: ' + categoriesRes.status);
      if (!hasCache) _loadingOverlay.show('正在解密数据', '正在解密您的笔记内容...');

      const notesData = await notesRes.json();
      const rawNotes = notesData.notes || notesData || [];
      const rawCategories = await categoriesRes.json();
      
      state.allCategories = await this.decryptCategories(rawCategories);
      // 去重同名分类
      state.allCategories = this._deduplicateCategories(state.allCategories);
      
      if (!hasCache) _loadingOverlay.show('正在解密笔记', `正在解密 ${rawNotes.length} 篇笔记...`);
      state.allNotes = await this.decryptNotes(rawNotes);

      // 🔐 始终刷新 UI（无论是首次加载还是解密后重新加载）
      _dashboardUpdater.updateStats();
      _dashboardUpdater.updateRecentUpdates();
      _dashboardUpdater.updateRecentActivity();
      if (_chartManager) _chartManager.updateCategoryPieChart();
      if (_chartManager) _chartManager.updateTrendChart();
      if (_chartManager) _chartManager.initDashboardCharts();
      _sidebarManager.renderCategories();

      try {
        await Promise.all([
          setCachedNotes(state.allNotes),
          setCachedCategories(state.allCategories)
        ]);
        _logManager.info('数据已缓存到 IndexedDB');
      } catch (e) {
        console.warn('写入 IndexedDB 缓存失败:', e);
      }

      _eventLogger.log('read', `加载完成: ${state.allNotes.length} 篇笔记, ${state.allCategories.length} 个分类`, '管理员', '成功');
      _loadingOverlay.show('正在加载事件日志', '正在同步历史事件记录...');
      // 事件日志已由 event-logger.js 处理
      _loadingOverlay.hide();
    } catch (e) { 
      console.error('数据加载失败:', e); 
      _logManager.error('数据加载失败: ' + e.message); 
      _toastManager.show('数据加载失败', 'error'); 
      // 🔐 BUG-020：API 请求失败时重置数据为0，防止 HTML 硬编码 data-target 显示非零值
      state.allNotes = [];
      state.allCategories = [];
      _dashboardUpdater.updateStats();
      _dashboardUpdater.updateRecentUpdates();
      _dashboardUpdater.updateRecentActivity();
      if (_chartManager) _chartManager.updateCategoryPieChart();
      if (_chartManager) _chartManager.updateTrendChart();
      _loadingOverlay.hide();
    }
  },

  _deduplicateCategories(categories) {
    const seen = new Map();
    const result = [];
    categories.forEach(cat => {
      if (!cat || !cat.id) {
        result.push(cat);
        return;
      }
      if (seen.has(cat.name)) {
        const existing = seen.get(cat.name);
        // 保留第一个有效 ID，删除重复项
        if (!existing.id || existing.id.startsWith('cat_')) {
          seen.set(cat.name, cat);
        }
        return;
      }
      seen.set(cat.name, cat);
      result.push(cat);
    });
    return result;
  },

  async decryptCategories(rawCategories) {
    const state = AppState;
    if (!Array.isArray(rawCategories)) return [];
    const catList = [];
    for (const cat of rawCategories) {
      if (!cat || !cat.name_cipher) continue;
      const catId = cat.id || `cat_${cat.name_cipher.substring(0, 8)}`;
      if (state.isDecrypted && state.decryptKey) {
        const decryptedName = await decrypt(cat.name_cipher, state.decryptKey).catch(() => '未命名分类');
        catList.push({ id: catId, name: decryptedName || '未命名分类', color: cat.color || '' });
      } else {
        // 加密模式：分类名显示密文前半段（保持页面样式，不截断）
        const cipherName = cat.name_cipher || '';
        const halfLen = Math.max(4, Math.floor(cipherName.length / 2));
        const displayName = cipherName.substring(0, halfLen);
        catList.push({ id: catId, name: displayName, color: cat.color || '', _isEncrypted: true });
      }
    }
    return catList;
  },

  /**
   * 重新解密所有笔记（在用户输入解密密码后调用）
   */
  async reDecryptAllNotes() {
    const state = AppState;
    if (!state.isDecrypted || !state.decryptKey) return;
    // 从 API 重新获取原始加密数据（笔记 + 分类）
    try {
      const [notesRes, categoriesRes] = await Promise.all([
        fetchNotesPaginated(API_BASE, state.userId, { page: 1, limit: 500, includeContent: false }),
        fetchCategories(API_BASE, state.userId)
      ]);
      if (!notesRes.ok) throw new Error('获取笔记失败');
      if (!categoriesRes.ok) throw new Error('获取分类失败');
      
      const notesData = await notesRes.json();
      const rawNotes = notesData.notes || notesData || [];
      const rawCategories = await categoriesRes.json();
      
      // 重新解密分类和笔记
      state.allCategories = await this.decryptCategories(rawCategories);
      state.allCategories = this._deduplicateCategories(state.allCategories);
      state.allNotes = await this.decryptNotes(rawNotes);
      
      // 刷新 UI
      if (_dashboardUpdater) {
        _dashboardUpdater.updateStats();
        _dashboardUpdater.updateRecentUpdates();
        _dashboardUpdater.updateRecentActivity();
      }
      if (_chartManager) {
        _chartManager.updateCategoryPieChart();
        _chartManager.updateTrendChart();
        _chartManager.initDashboardCharts();
      }
      if (_sidebarManager) _sidebarManager.renderCategories();
      try { 
        await Promise.all([
          setCachedNotes(state.allNotes),
          setCachedCategories(state.allCategories)
        ]);
      } catch (e) {}
    } catch (e) {
      console.error('重新解密失败:', e);
    }
  },

  async decryptNotes(rawNotes) {
    const state = AppState;
    if (!Array.isArray(rawNotes)) return [];
    const results = [];
    for (const note of rawNotes) {
      if (!note || !note.id) continue;
      try {
        if (note.title_cipher && typeof note.title_cipher === 'string' && note.title_cipher.length > 10) {
          // 正常
        } else if (note.title && typeof note.title === 'string' && note.title.length > 10 && !note.title_cipher) {
          note.title_cipher = note.title;
        }
        
        if (state.isDecrypted && state.decryptKey) {
          // 解密模式：正常解密
          const titleP = (note.title_cipher != null) ? decrypt(String(note.title_cipher), state.decryptKey).catch(() => '') : Promise.resolve('');
          const categoryP = (note.category_cipher != null) ? decrypt(String(note.category_cipher), state.decryptKey).catch(() => '') : Promise.resolve('');
          const tagsP = (note.tags_cipher != null) ? decrypt(String(note.tags_cipher), state.decryptKey).catch(() => null) : Promise.resolve(null);
          const [title, category, tagsCipher] = await Promise.all([titleP, categoryP, tagsP]);

          let tagArray = [];
          if (tagsCipher) {
            try {
              const parsed = JSON.parse(tagsCipher);
              tagArray = Array.isArray(parsed) 
                ? parsed.map(t => String(t).trim()).filter(Boolean).filter(t => !t.startsWith('__meta:'))
                : [String(parsed)].filter(t => !t.startsWith('__meta:'));
            } catch (e) {
              tagArray = tagsCipher.split(',').map(t => t.trim()).filter(Boolean).filter(t => !t.startsWith('__meta:'));
            }
          }

          let categoryId = category || "";
          let categoryName = "未分类";
          if (categoryId.length > 30) {
            const foundCat = state.allCategories.find(c => c.id === categoryId);
            if (foundCat) categoryName = foundCat.name;
          } else if (categoryId) {
            categoryName = categoryId;
            const foundCat = state.allCategories.find(c => c.name === categoryId);
            if (foundCat) categoryId = foundCat.id;
          }

          results.push({
            id: note.id,
            title: title || "未命名笔记",
            content: "",
            category: categoryName,
            categoryId,
            tags: tagArray,
            tagsStr: tagArray.join(', '),
            updated_at: new Date(note.updated_at).getTime(),
            created_at: new Date(note.created_at).getTime(),
            revision_count: note.revision_count ?? 1
          });
        } else {
          // 加密模式：显示密文前半段（保持页面样式完整）
          const cipherTitle = note.title_cipher || note.title || '';
          const halfTitleLen = Math.max(4, Math.floor(cipherTitle.length / 2));
          const displayTitle = cipherTitle.length > 4 ? cipherTitle.substring(0, halfTitleLen) : (cipherTitle || '');

          const cipherCategory = note.category_cipher || '';
          const halfCatLen = Math.max(4, Math.floor(cipherCategory.length / 2));
          const displayCategory = cipherCategory.length > 4 ? cipherCategory.substring(0, halfCatLen) : '';

          const cipherTags = note.tags_cipher || '';
          const halfTagsLen = Math.max(4, Math.floor(cipherTags.length / 2));
          const displayTags = cipherTags.length > 4 ? [cipherTags.substring(0, halfTagsLen)] : [];

          results.push({
            id: note.id,
            title: displayTitle || '(加密内容)',
            content: "",
            category: displayCategory,
            categoryId: cipherCategory,
            tags: displayTags,
            tagsStr: displayTags.join(', '),
            _isEncrypted: true,
            _rawTitleCipher: note.title_cipher || note.title || '',
            updated_at: new Date(note.updated_at).getTime(),
            created_at: new Date(note.created_at).getTime(),
            revision_count: note.revision_count ?? 1
          });
        }
      } catch (e) {
        results.push({ id: note.id, title: "(加密内容)", content: "", category: "未分类", tags: [], tagsStr: '', updated_at: Date.now(), created_at: Date.now(), revision_count: 1 });
      }
    }
    return results;
  },

  async loadNoteContent(noteId) {
    const state = AppState;
    if (!state.isDecrypted) return ''; // 未解密状态不返回内容
    const cached = state.noteContentCache[noteId];
    if (cached !== undefined) return cached;
    const noteInMemory = state.allNotes.find(n => n.id === noteId);
    if (noteInMemory && noteInMemory.content) {
      state.noteContentCache[noteId] = noteInMemory.content;
      return noteInMemory.content;
    }
    try {
      const res = await fetchNoteById(API_BASE, state.userId, noteId);
      if (!res.ok) throw new Error('获取笔记内容失败');
      const data = await res.json();
      const rawNote = data.note || data;
      const ciphertext = rawNote.ciphertext || rawNote.content || '';
      if (!ciphertext) { state.noteContentCache[noteId] = ''; return ''; }
      const content = await decrypt(ciphertext, state.decryptKey).catch(() => '');
      state.noteContentCache[noteId] = content;
      if (noteInMemory) noteInMemory.content = content;
      return content;
    } catch (e) {
      console.error('获取笔记内容失败:', e);
      return '';
    }
  }
};