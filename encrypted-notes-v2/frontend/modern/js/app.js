// ============================================================
// v6.1.1 — 主应用 JavaScript 逻辑（重构版）
// 仪表盘 / 系统 / 分析 / 事件 / 设置 + 对话框
// ============================================================

'use strict';

// Promise.allSettled polyfill (兼容旧环境)
if (typeof Promise.allSettled !== 'function') {
  Promise.allSettled = function(promises) {
    return Promise.all(
      promises.map(p =>
        Promise.resolve(p).then(
          value => ({ status: 'fulfilled', value }),
          reason => ({ status: 'rejected', reason })
        )
      )
    );
  };
}

import { getKeyHash, decrypt, encrypt } from "../../shared/crypto/index.js";
import { API_BASE, loginUser, registerUser, resetPassword, fetchNotes, fetchNotesPaginated, fetchCategories, saveNote as apiSave, createNoteV2, updateNoteV2, deleteNote as apiDeleteNote, removeCategory as apiRemoveCategory, saveCategory as apiSaveCategory, fetchTrashNotes, restoreNote, permanentDeleteNote, clearTrash } from "../../shared/api/index.js";
import { showVersionHistory, closeVersionHistory } from "./version-history.js";
import { showRestoreDialog } from "./restore-dialog.js";
import autoLockManager from "./auto-lock.js";
import { getCachedNotes, setCachedNotes, getCachedCategories, setCachedCategories, clearAllCache } from "../../shared/utils/note-cache.js";

// ====================== 配置常量 ======================
const CONFIG = {
  CHART_DESTROY_DELAY: 100,
  COUNT_ANIMATION_DURATION: 1000,
  TOAST_DURATION: 1200,
  ANIMATION_INTERVAL: 16,
  MAX_LOG_ENTRIES: 50,
  PAGE_TRANSITION_DELAY: 10,
  LOG_TYPES: {
    SUCCESS: 'log-success',
    WARNING: 'log-warning',
    ERROR: 'log-error',
    INFO: 'log-info'
  },
  ALERT_STYLES: {
    error: { icon: 'circle-exclamation', color: 'text-red-400' },
    success: { icon: 'circle-check', color: 'text-emerald-400' },
    info: { icon: 'info-circle', color: 'text-indigo-400' }
  },
  CHART_COLORS: {
    primary: '#6366f1',
    secondary: '#8b5cf6',
    cyan: '#06b6d4',
    emerald: '#10b981',
    text: '#94a3b8',
    grid: 'rgba(51,65,85,0.5)'
  },
  CHART_DEFAULTS: {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: '#94a3b8' } }
    },
    scales: {
      x: { grid: { color: 'rgba(51,65,85,0.5)' }, ticks: { color: '#94a3b8' } },
      y: { grid: { color: 'rgba(51,65,85,0.5)' }, ticks: { color: '#94a3b8' } }
    }
  },
  TIME_FILTER_DATA: {
    week: {
      labels: ['周一','周二','周三','周四','周五','周六','周日'],
      create: [3,5,2,4,6,1,0],
      edit: [1,3,2,4,5,0,0]
    },
    month: {
      labels: ['1月','2月','3月','4月','5月'],
      create: [15,25,20,35,45],
      edit: [5,15,10,20,25]
    },
    year: {
      labels: ['2021','2022','2023','2024','2025','2026'],
      create: [120,180,220,280,350,45],
      edit: [50,80,120,150,200,25]
    }
  }
};

// ====================== 全局状态 ======================
let charts = {};
let masterKey = "";
let userId = "";
let allNotes = [];
let allCategories = [];

// ====================== 工具函数 ======================
const Utils = {
  getElement(id) { return document.getElementById(id); },
  queryAll(selector) { return document.querySelectorAll(selector); },
  query(selector) { return document.querySelector(selector); },
  toggleClass(el, className, force) { if (el) el.classList.toggle(className, force); },
  getAttr(el, attr) { return el ? el.getAttribute(attr) : null; },
  formatTime(date) { return date.toLocaleTimeString('zh-CN', { hour12: false }); },
  formatDateTime(date) { return date.toLocaleString('zh-CN', { hour12: false }); },
  timeAgo(timestamp) {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 60) return '刚刚';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}分钟前`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}小时前`;
    const days = Math.floor(hours / 24);
    return `${days}天前`;
  }
};

// ====================== 时间显示 ======================
const TimeManager = {
  init() { this.update(); setInterval(() => this.update(), 1000); },
  update() { const el = Utils.getElement('current-time'); if (el) el.textContent = Utils.formatTime(new Date()); }
};

// ====================== 数字增长动画 ======================
const CountAnimation = {
  init() { Utils.queryAll('.animate-count').forEach(counter => { this.animate(counter); }); },
  animate(counter) {
    const target = parseInt(Utils.getAttr(counter, 'data-target')) || 0;
    const step = target / (CONFIG.COUNT_ANIMATION_DURATION / CONFIG.ANIMATION_INTERVAL);
    let current = 0;
    const timer = setInterval(() => {
      current += step;
      if (current >= target) { counter.textContent = target; clearInterval(timer); }
      else { counter.textContent = Math.floor(current); }
    }, CONFIG.ANIMATION_INTERVAL);
  }
};

// ====================== 实时日志 ======================
// ====================== 事件日志系统 ======================
let eventLogs = [];
const EventLogger = {
  _nextId: 1,
  _getTypeStyle(type) {
    const map = { 
      创建: 'amber', 编辑: 'purple', 删除: 'red', 系统: 'blue',
      读取: 'teal', API: 'cyan', 缓存: 'emerald', 同步: 'indigo',
      成功: 'green', 失败: 'red'
    };
    return map[type] || 'blue';
  },
  _getTypeFrom(actionType) {
    if (actionType === 'create') return '创建';
    if (actionType === 'edit') return '编辑';
    if (actionType === 'delete') return '删除';
    if (actionType === 'read') return '读取';
    if (actionType === 'api') return 'API';
    if (actionType === 'cache') return '缓存';
    if (actionType === 'sync') return '同步';
    if (actionType === 'system') return '系统';
    return '系统';
  },
  log(actionType, description, operator = '管理员', status = '成功') {
    const id = this._nextId++;
    const typeName = this._getTypeFrom(actionType);
    const entry = {
      id,
      time: new Date().toISOString(),
      type: typeName,
      typeColor: this._getTypeStyle(typeName),
      description,
      operator,
      status,
      statusColor: status === '成功' ? 'green' : status === '失败' ? 'red' : 'amber'
    };
    eventLogs.unshift(entry);
    // 也同步到实时日志
    LogManager.info(description);
    // 异步推送到后端持久化（不阻塞主线程）
    if (userId) {
      try { EventPersistence.pushEvent(entry); } catch (_) {}
    }
    // 限制事件记录数量
    if (eventLogs.length > 200) eventLogs.length = 200;
    return entry;
  },
  getFiltered(filterType = '全部', dateFrom = '', dateTo = '') {
    let result = eventLogs;
    if (filterType !== '全部') {
      result = result.filter(e => e.type === filterType);
    }
    if (dateFrom) {
      const from = new Date(dateFrom);
      result = result.filter(e => new Date(e.time) >= from);
    }
    if (dateTo) {
      const to = new Date(dateTo);
      to.setHours(23, 59, 59, 999);
      result = result.filter(e => new Date(e.time) <= to);
    }
    return result;
  },
  renderTable(filterType = '全部', dateFrom = '', dateTo = '') {
    const tbody = Utils.getElement('events-table-body');
    if (!tbody) return;
    const filtered = this.getFiltered(filterType, dateFrom, dateTo);
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="text-center py-8 text-gray-400 text-sm">暂无事件记录</td></tr>';
      return;
    }
    tbody.innerHTML = filtered.map(e => {
      const timeStr = new Date(e.time).toLocaleString('zh-CN', { hour12: false });
      const typeColorMap = { amber: 'bg-amber-500/10 text-amber-400', purple: 'bg-purple-500/10 text-purple-400', red: 'bg-red-500/10 text-red-400', blue: 'bg-blue-500/10 text-blue-400', green: 'bg-green-500/10 text-green-400', teal: 'bg-teal-500/10 text-teal-400', cyan: 'bg-cyan-500/10 text-cyan-400', emerald: 'bg-emerald-500/10 text-emerald-400', indigo: 'bg-indigo-500/10 text-indigo-400' };
      const statusColorMap = { green: 'bg-green-500/10 text-green-400', red: 'bg-red-500/10 text-red-400', amber: 'bg-amber-500/10 text-amber-400' };
      return `<tr class="hover:bg-dark-lighter/50 transition-colors">
        <td class="py-3 px-4 text-sm text-gray-400">${timeStr}</td>
        <td class="py-3 px-4"><span class="px-2 py-1 ${typeColorMap[e.typeColor] || typeColorMap.blue} text-xs rounded">${e.type}</span></td>
        <td class="py-3 px-4 text-sm text-gray-300">${DashboardUpdater._escapeHtml(e.description)}</td>
        <td class="py-3 px-4 text-sm text-gray-300">${DashboardUpdater._escapeHtml(e.operator)}</td>
        <td class="py-3 px-4"><span class="px-2 py-1 ${statusColorMap[e.statusColor] || statusColorMap.green} text-xs rounded">${e.status}</span></td>
      </tr>`;
    }).join('');
  },
  initEventFilters() {
    const filterBtns = Utils.queryAll('#events-page .events-filter-btn');
    const dateFrom = Utils.getElement('events-date-from');
    const dateTo = Utils.getElement('events-date-to');
    
    filterBtns.forEach(btn => {
      btn.addEventListener('click', function() {
        filterBtns.forEach(b => {
          b.classList.remove('bg-indigo-600', 'text-white');
          b.classList.add('bg-dark-lighter', 'hover:bg-dark', 'text-gray-300');
        });
        this.classList.remove('bg-dark-lighter', 'hover:bg-dark', 'text-gray-300');
        this.classList.add('bg-indigo-600', 'text-white');
        const filterType = this.getAttribute('data-filter') || '全部';
        EventLogger.renderTable(filterType, dateFrom ? dateFrom.value : '', dateTo ? dateTo.value : '');
      });
    });
    if (dateFrom) dateFrom.addEventListener('change', () => EventLogger.renderTable(
      document.querySelector('#events-page .events-filter-btn.bg-indigo-600')?.getAttribute('data-filter') || '全部',
      dateFrom.value, dateTo ? dateTo.value : ''
    ));
    if (dateTo) dateTo.addEventListener('change', () => EventLogger.renderTable(
      document.querySelector('#events-page .events-filter-btn.bg-indigo-600')?.getAttribute('data-filter') || '全部',
      dateFrom ? dateFrom.value : '', dateTo.value
    ));
  },
  // 重写 LogManager 以同时写入事件日志
  // ⚠️ 注意：EventLogger.log 内部已调用 LogManager.info（第174行）
  // 所以这里不能直接调 EventLogger.log，否则会导致无限递归！
  // 改用 _pushEventIfNotNoisy 直接记录事件到后端，不经过 EventLogger.log
  initLogManagerOverride() {
    const originalInfo = LogManager.info;
    const originalSuccess = LogManager.success;
    const originalWarning = LogManager.warning;
    const originalError = LogManager.error;
    
    // 过滤噪音日志：导航、图表、统计等频繁操作不推送到事件日志
    const noisyPrefixes = ['统计:', '切换到', '打开', '关闭所有', '触发快捷键', '页面加载', '请求笔记', '从缓存', '数据已缓存'];
    
    // 直接推送到事件日志和持久化，不经过 EventLogger.log（避免递归）
    const _pushEvent = (actionType, description, operator = '管理员', status = '成功') => {
      // EventLogger.log 会调 LogManager.info，所以不能走完整的 log
      // 直接构造 entry 并推送
      const entry = {
        id: EventLogger._nextId++,
        time: new Date().toISOString(),
        type: EventLogger._getTypeFrom(actionType),
        typeColor: EventLogger._getTypeStyle(EventLogger._getTypeFrom(actionType)),
        description,
        operator,
        status,
        statusColor: status === '成功' ? 'green' : status === '失败' ? 'red' : 'amber'
      };
      eventLogs.unshift(entry);
      if (eventLogs.length > 200) eventLogs.length = 200;
      if (userId) {
        try { EventPersistence.pushEvent(entry); } catch (_) {}
      }
    };
    
    LogManager.info = (m) => {
      originalInfo.call(LogManager, m);
      if (!m.startsWith('触发') && !m.startsWith('切换') && !noisyPrefixes.some(p => m.startsWith(p))) {
        _pushEvent('system', m);
      }
    };
    LogManager.success = (m) => {
      originalSuccess.call(LogManager, m);
      _pushEvent('system', m);
    };
    LogManager.error = (m) => {
      originalError.call(LogManager, m);
      _pushEvent('system', '错误: ' + m, '系统', '失败');
    };
  }
};

const LogManager = {
  add(type, message) {
    const container = Utils.getElement('real-time-log');
    if (!container) return;
    const time = Utils.formatTime(new Date());
    const typeClass = CONFIG.LOG_TYPES[type] || CONFIG.LOG_TYPES.INFO;
    const entry = document.createElement('div');
    entry.className = 'log-entry';
    entry.innerHTML = `<span class="log-time">[${time}]</span><span class="${typeClass}">${type}</span><span> ${message}</span>`;
    container.appendChild(entry);
    container.scrollTop = container.scrollHeight;
    if (container.children.length > CONFIG.MAX_LOG_ENTRIES) container.removeChild(container.firstChild);
  },
  info(m) { this.add('INFO', m); }, success(m) { this.add('SUCCESS', m); }, warning(m) { this.add('WARNING', m); }, error(m) { this.add('ERROR', m); }
};

// ====================== Toast 提示 ======================
const ToastManager = {
  show(message, type = 'info') {
    this.removeExisting();
    const alert = this.createAlert(message, type);
    document.body.appendChild(alert);
    setTimeout(() => this.autoRemove(alert), CONFIG.TOAST_DURATION);
  },
  removeExisting() { const existing = Utils.query('.custom-alert'); if (existing) existing.remove(); },
  createAlert(message, type) {
    const styleConfig = CONFIG.ALERT_STYLES[type] || CONFIG.ALERT_STYLES.info;
    const borderClass = { error: 'border-red-500/30', success: 'border-emerald-500/30', info: 'border-indigo-500/30' }[type] || 'border-indigo-500/30';
    const alert = document.createElement('div');
    alert.className = `custom-alert glass-effect rounded-lg p-4 shadow-lg max-w-sm transform transition-all duration-300 ${borderClass}`;
    alert.innerHTML = `<div class="flex items-start space-x-3"><i class="fa-solid fa-${styleConfig.icon} ${styleConfig.color} text-lg mt-0.5"></i><div class="flex-1"><p class="text-white text-sm">${message}</p></div><button class="text-gray-400 hover:text-white" onclick="this.parentElement.parentElement.remove()"><i class="fa-solid fa-times"></i></button></div>`;
    return alert;
  },
  autoRemove(alert) { 
    if (alert.parentElement) {
      alert.classList.add('toast-fade-out');
      setTimeout(() => alert.remove(), 300); 
    }
  }
};

// ====================== 未保存更改检测 ======================
const UnsavedChangesDetector = {
  check() {
    const drafts = DraftManager.getAll();
    const unsavedDrafts = drafts.filter(d => d.noteId && d.status !== 'saved');
    if (unsavedDrafts.length === 0) return;

    unsavedDrafts.forEach(draft => {
      const note = allNotes.find(n => n.id === draft.noteId);
      const noteTitle = note ? note.title : draft.title;
      setTimeout(() => {
        if (confirm(`检测到笔记「${noteTitle}」有未保存的更改，是否恢复编辑？`)) {
          const title = Utils.getElement('new-note-title');
          const editor = Utils.getElement('new-note-editor');
          const catSelect = Utils.getElement('new-note-category');
          const tagsInput = Utils.getElement('new-note-tags');
          if (title) title.value = draft.title;
          if (editor) editor.innerHTML = draft.content;
          if (catSelect) catSelect.value = draft.category || '未分类';
          if (tagsInput) tagsInput.value = draft.tags || '';
          const nd = Utils.getElement('new-note-dialog');
          if (nd) {
            nd.style.display = 'flex';
            NoteEditor.populateCategories();
            NoteEditor._initTagDropdown();
          }
          ToastManager.show('已恢复未保存的编辑内容', 'info');
        }
      }, 500);
    });
  },
  saveEditState(noteId, title, content, category, tags) {
    const drafts = DraftManager.getAll();
    const existing = drafts.find(d => d.noteId === noteId);
    if (existing) {
      existing.title = title;
      existing.content = content;
      existing.category = category;
      existing.tags = tags;
      existing.updatedAt = Date.now();
      existing.status = 'draft';
      existing.statusText = '编辑中...';
      DraftManager.update(existing);
    } else {
      const draft = {
        id: Date.now().toString(36) + Math.random().toString(36).substring(2,6),
        noteId: noteId,
        title: title,
        content: content,
        category: category,
        tags: tags,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        status: 'draft',
        statusText: '编辑中...'
      };
      DraftManager.save(draft);
    }
  },
  clearEditState(noteId) {
    const drafts = DraftManager.getAll().filter(d => d.noteId !== noteId);
    localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
  }
};

// ====================== 加载遮罩管理 ======================
const LoadingOverlay = {
  show(text, subtext) {
    const overlay = document.getElementById('loading-overlay');
    if (!overlay) return;
    const textEl = overlay.querySelector('.loader-text');
    const subtextEl = overlay.querySelector('.loader-subtext');
    if (textEl && text) textEl.textContent = text;
    if (subtextEl && subtext) subtextEl.textContent = subtext;
    overlay.classList.remove('hidden');
  },
  hide() {
    const overlay = document.getElementById('loading-overlay');
    if (!overlay) return;
    overlay.classList.add('hidden');
  }
};

// ====================== 事件日志持久化服务 ======================
const EventPersistence = {
  _pendingEvents: [],  // 待推送的事件队列
  _flushTimer: null,   // 定时器

  /**
   * 从后端加载历史事件
   */
  async loadHistory() {
    try {
      const token = sessionStorage.getItem('authToken');
      const headers = { 'X-User-Id': userId };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}/api/events?userId=${userId}`, { headers });
      if (!res.ok) throw new Error('获取事件历史失败');
      const data = await res.json();
      if (data && data.ok && Array.isArray(data.events)) {
        const existingIds = new Set(eventLogs.map(e => e.id));
        const remoteEvents = data.events.filter(e => !existingIds.has('remote_' + e.id));
        const mapped = remoteEvents.map(e => ({
          id: 'remote_' + e.id,
          time: e.time,
          type: e.type,
          typeColor: EventLogger._getTypeStyle(e.type),
          description: e.description,
          operator: e.operator || '管理员',
          status: e.status || '成功',
          statusColor: e.status === '成功' ? 'green' : e.status === '失败' ? 'red' : 'amber'
        }));
        eventLogs = [...mapped, ...eventLogs]
          .sort((a, b) => new Date(b.time) - new Date(a.time));
        if (eventLogs.length > 500) eventLogs.length = 500;
      }
    } catch (e) {
      console.warn('加载历史事件失败:', e.message);
    }
  },
  /**
   * 批量推送事件到后端（5秒聚合一次，减少 API 请求）
   */
  pushEvent(entry) {
    this._pendingEvents.push(entry);
    if (!this._flushTimer) {
      this._flushTimer = setTimeout(() => this._flush(), 5000);
    }
  },
  async _flush() {
    this._flushTimer = null;
    if (this._pendingEvents.length === 0) return;
    const batch = this._pendingEvents.splice(0, 50);
    const token = sessionStorage.getItem('authToken');
    const headers = { 'Content-Type': 'application/json', 'X-User-Id': userId };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    try {
      await fetch(`${API_BASE}/api/events`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ events: batch.map(e => ({ time: e.time, type: e.type, description: e.description, operator: e.operator, status: e.status })) })
      });
    } catch (e) {
      console.warn('批量推送事件失败:', e.message);
    }
  }
};

// ====================== 数据加载 ======================
// 缓存已获取内容的笔记，避免重复请求
const noteContentCache = {};

const DataLoader = {
  async loadAll() {
    userId = sessionStorage.getItem('userId') || "";
    masterKey = sessionStorage.getItem('masterKey') || "";
    if (!userId || !masterKey) { 
      ToastManager.show('请先登录', 'error'); 
      LogManager.error('未检测到登录状态'); 
      LoadingOverlay.hide();
      return; 
    }
    // 检查是否处于锁定状态，如果是则显示锁定页面
    if (sessionStorage.getItem('isLocked') === 'true') {
      autoLockManager._immediateLock();
      LoadingOverlay.hide();
      return;
    }
    // ===== 策略：先检查 IndexedDB 缓存，有缓存立即渲染，再后台同步 =====
    let hasCache = false;
    try {
      const [cachedNotes, cachedCategories] = await Promise.all([
        getCachedNotes(),
        getCachedCategories()
      ]);
      if (cachedNotes && cachedNotes.length > 0 && cachedCategories) {
        allCategories = cachedCategories;
        allNotes = cachedNotes;
        hasCache = true;
        LogManager.info(`从缓存恢复 ${allNotes.length} 篇笔记, ${allCategories.length} 个分类`);
      }
    } catch (e) {
      console.warn('读取 IndexedDB 缓存失败:', e);
    }

    if (hasCache) {
      // 有缓存：立即渲染，不显示 loading 遮罩
      DashboardUpdater.updateStats();
      DashboardUpdater.updateRecentUpdates();
      DashboardUpdater.updateRecentActivity();
      DashboardUpdater.updateCategoryPieChart();
      DashboardUpdater.updateTrendChart();
      ChartManager.initDashboardCharts();
      SidebarManager.renderCategories();
    } else {
      // 无缓存：显示 loading 遮罩
      LoadingOverlay.show('正在连接服务器', '正在获取您的笔记数据...');
    }

    try {
      if (!hasCache) LoadingOverlay.show('正在请求数据', '正在从后端获取笔记和分类列表...');
      
      const [notesRes, categoriesRes] = await Promise.all([
        fetchNotesPaginated(API_BASE, userId, { page: 1, limit: 500, includeContent: false }),
        fetchCategories(API_BASE, userId)
      ]);
      
      if (!notesRes.ok) throw new Error('获取笔记失败: ' + notesRes.status);
      if (!categoriesRes.ok) throw new Error('获取分类失败: ' + categoriesRes.status);
      if (!hasCache) LoadingOverlay.show('正在解密数据', '正在解密您的笔记内容...');
      const notesData = await notesRes.json();
      const rawNotes = notesData.notes || notesData || [];
      const rawCategories = await categoriesRes.json();
      allCategories = await this.decryptCategories(rawCategories);
      if (!hasCache) LoadingOverlay.show('正在解密笔记', `正在解密 ${rawNotes.length} 篇笔记...`);
      allNotes = await this.decryptNotes(rawNotes);
      if (!hasCache) LoadingOverlay.show('正在渲染页面', '正在更新数据看板和图表...');
      // 无缓存时渲染（有缓存时已在上面渲染过）
      if (!hasCache) {
        DashboardUpdater.updateStats();
        DashboardUpdater.updateRecentUpdates();
        DashboardUpdater.updateRecentActivity();
        DashboardUpdater.updateCategoryPieChart();
        DashboardUpdater.updateTrendChart();
        ChartManager.initDashboardCharts();
        SidebarManager.renderCategories();
      }
      // 写入 IndexedDB 缓存（供下次刷新使用）
      try {
        await Promise.all([
          setCachedNotes(allNotes),
          setCachedCategories(allCategories)
        ]);
        LogManager.info('数据已缓存到 IndexedDB');
      } catch (e) {
        console.warn('写入 IndexedDB 缓存失败:', e);
      }
      EventLogger.log('read', `加载完成: ${allNotes.length} 篇笔记, ${allCategories.length} 个分类`, '管理员', '成功');
      // 加载历史事件
      LoadingOverlay.show('正在加载事件日志', '正在同步历史事件记录...');
      await EventPersistence.loadHistory();
      EventLogger.renderTable();
      LoadingOverlay.hide();
    } catch (e) { 
      console.error('数据加载失败:', e); 
      LogManager.error('数据加载失败: ' + e.message); 
      ToastManager.show('数据加载失败', 'error'); 
      LoadingOverlay.hide();
    }
  },

  /**
   * 按需获取单篇笔记的内容（延迟解密）
   * 用户打开笔记时才调用，避免首次加载全量内容
   */
  async loadNoteContent(noteId) {
    // 先检查内存中已有的内容（已解密的情况）
    const cached = noteContentCache[noteId];
    if (cached !== undefined) return cached;
    
    // 检查 allNotes 中是否已有内容
    const noteInMemory = allNotes.find(n => n.id === noteId);
    if (noteInMemory && noteInMemory.content) {
      noteContentCache[noteId] = noteInMemory.content;
      return noteInMemory.content;
    }
    
    // 从后端按需获取内容
    try {
      const { fetchNoteById } = await import("../../shared/api/index.js");
      const res = await fetchNoteById(API_BASE, userId, noteId);
      if (!res.ok) throw new Error('获取笔记内容失败');
      const data = await res.json();
      const rawNote = data.note || data;
      const ciphertext = rawNote.ciphertext || rawNote.content || '';
      if (!ciphertext) {
        noteContentCache[noteId] = '';
        return '';
      }
      const content = await decrypt(ciphertext, masterKey).catch(() => '');
      noteContentCache[noteId] = content;
      // 同步更新 allNotes 中的内容缓存
      if (noteInMemory) noteInMemory.content = content;
      return content;
    } catch (e) {
      console.error('获取笔记内容失败:', e);
      ToastManager.show('获取笔记内容失败', 'error');
      return '';
    }
  },
  /**
   * 解密单篇笔记（辅助函数）
   */
  async _decryptOneNote(note) {
    try {
      if (!note || !note.id) {
        return { id: 'unknown', title: "(无效笔记)", content: "", category: "未分类", tags: [], tagsStr: '', updated_at: Date.now(), created_at: Date.now(), revision_count: 1 };
      }
      // 并行解密标题、分类和标签（这三项在列表渲染时就需要）
      // 🔍 调试：打印原始密文前 50 字符，帮助定位解密失败问题
      if (note.title_cipher && typeof note.title_cipher === 'string' && note.title_cipher.length > 10) {
        // 正常密文，继续
      } else if (note.title && typeof note.title === 'string' && note.title.length > 10 && !note.title_cipher) {
        // fallback: 如果后端返回的 title 列是密文（v2 表结构），直接用它
        note.title_cipher = note.title;
      }
      const titleP = (note.title_cipher != null) ? decrypt(String(note.title_cipher), masterKey).catch(() => '') : Promise.resolve('');
      const categoryP = (note.category_cipher != null) ? decrypt(String(note.category_cipher), masterKey).catch(() => '') : Promise.resolve('');
      const tagsP = (note.tags_cipher != null) ? decrypt(String(note.tags_cipher), masterKey).catch(() => null) : Promise.resolve(null);
      const [title, category, tagsCipher] = await Promise.all([
        titleP, categoryP, tagsP
      ]);

      // 解析标签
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

      // 分类ID→名称映射
      let categoryId = category || "";
      let categoryName = "未分类";
      if (categoryId.length > 30) {
        const foundCat = allCategories.find(c => c.id === categoryId);
        if (foundCat) categoryName = foundCat.name;
      } else if (categoryId) {
        categoryName = categoryId;
        const foundCat = allCategories.find(c => c.name === categoryId);
        if (foundCat) categoryId = foundCat.id;
      }

      // 🚀 性能优化：列表加载时不解密笔记内容，内容通过 loadNoteContent() 按需加载
      // 只有在后端返回了 ciphertext 且包含在响应中时才解密（兼容旧数据），
      // 但现代版列表请求已设置 includeContent:false，所以 ciphertext 为 undefined
      const content = "";

      return { 
        id: note.id, 
        title: title || "未命名笔记", 
        content, 
        category: categoryName, 
        categoryId,
        tags: tagArray,
        tagsStr: tagArray.join(', '),
        updated_at: new Date(note.updated_at).getTime(), 
        created_at: new Date(note.created_at).getTime(), 
        revision_count: note.revision_count || 1 
      };
    } catch (e) {
      return { 
        id: note.id, 
        title: "(加密内容)", 
        content: "", 
        category: "未分类", 
        tags: [],
        tagsStr: '',
        updated_at: new Date(note.updated_at).getTime(), 
        created_at: new Date(note.created_at).getTime(), 
        revision_count: note.revision_count || 1 
      };
    }
  },

  /**
   * 并行解密所有笔记（性能优化：Promise.all 替代串行 for...of）
   */
  async decryptNotes(rawNotes) {
    // 使用 Promise.allSettling 并行解密所有笔记，大幅缩短总耗时
    const results = await Promise.allSettled(
      rawNotes.map(note => this._decryptOneNote(note))
    );
    return results.map(r => r.status === 'fulfilled' ? r.value : {
      id: 'unknown', title: "(解密失败)", content: "", category: "未分类",
      tags: [], tagsStr: '', updated_at: Date.now(), created_at: Date.now(), revision_count: 1
    });
  },
  async decryptCategories(rawCategories) {
    // 安全检查：确保 rawCategories 是数组（后端可能返回 { categories: [...] } 或直接数组）
    if (!rawCategories) return [];
    const catArray = Array.isArray(rawCategories) ? rawCategories : (rawCategories.categories || rawCategories.data || []);
    if (!Array.isArray(catArray) || catArray.length === 0) return [];
    
    // 并行解密所有分类名称（带 .catch 保护）
    const results = await Promise.allSettled(
      catArray.map(async (cat) => {
        try {
          const name = cat.name_cipher ? await decrypt(String(cat.name_cipher), masterKey).catch(() => '') : '';
          return { id: cat.id, name: name || "(未命名分类)", color: cat.color || "#6366f1" };
        } catch (e) {
          return { id: cat.id || 'unknown', name: "(未命名分类)", color: "#6366f1" };
        }
      })
    );
    const decrypted = results.map(r => r.status === 'fulfilled' ? r.value : { id: '', name: "(解密失败)", color: "#6366f1" });
    // 去重检查
    const nameCount = {};
    decrypted.forEach(cat => {
      if (cat.name === "(加密分类)") return;
      nameCount[cat.name] = (nameCount[cat.name] || 0) + 1;
    });
    Object.entries(nameCount).forEach(([name, count]) => {
      if (count > 1) {
        const warnMsg = `⚠️ 检测到 ${count} 个同名分类「${name}」，请考虑删除或合并重复分类`;
        console.warn(warnMsg);
        LogManager.warning(warnMsg);
      }
    });
    return decrypted;
  }
};

// ====================== 仪表盘更新 + 对话框填充 ======================
const DashboardUpdater = {
  updateStats() {
    const totalNotes = allNotes.length, totalCategories = allCategories.length;
    const tagsSet = new Set(); 
    allNotes.forEach(n => { 
      if (n.tags && n.tags.length > 0) {
        n.tags.forEach(t => { 
          const tag = t.trim();
          if (tag && !tag.startsWith('__meta:')) tagsSet.add(tag); 
        });
      }
    });
    const totalTags = tagsSet.size;
    this._updateCard('总笔记数', totalNotes); this._updateCard('总分类数', totalCategories); this._updateCard('总标签数', totalTags);
    const countElements = Utils.queryAll('.animate-count');
    if (countElements.length >= 3) { countElements[0].setAttribute('data-target', totalNotes); countElements[1].setAttribute('data-target', totalCategories); countElements[2].setAttribute('data-target', totalTags); }
    CountAnimation.init();
    LogManager.info(`统计: ${totalNotes} 笔记, ${totalCategories} 分类, ${totalTags} 标签`);
  },
  _updateCard(label, value) {
    Utils.queryAll('.compact-card').forEach(card => {
      const p = card.querySelector('p');
      if (p && p.textContent.trim() === label) { 
        const h3 = card.querySelector('h3'); 
        if (h3) h3.textContent = value;
        if (label === '回收站') {
          const statusDiv = card.querySelector('.flex.items-center.text-xs');
          if (statusDiv) {
            const span = statusDiv.querySelector('span:last-child');
            if (span) {
              const count = parseInt(value) || 0;
              if (count > 0) {
                span.textContent = count + '条笔记';
                span.className = 'trash-status-active font-medium';
                statusDiv.querySelector('i')?.classList.replace('text-emerald-400', 'text-red-400');
              } else {
                span.textContent = '已清空';
                span.className = 'trash-status-empty font-medium';
                statusDiv.querySelector('i')?.classList.replace('text-red-400', 'text-emerald-400');
              }
            }
          }
        }
      }
    });
  },
  updateRecentUpdates() {
    const container = Utils.getElement('recent-updates-container');
    if (!container) return;
    const sorted = [...allNotes].sort((a, b) => b.updated_at - a.updated_at).slice(0, 5);
    if (sorted.length === 0) { container.innerHTML = '<div class="text-center text-gray-500 py-8 text-sm">暂无笔记数据</div>'; return; }
    const catColorMap = {};
    allCategories.forEach(cat => { catColorMap[cat.name] = cat.color; });
    container.innerHTML = sorted.map(note => {
      const cc = catColorMap[note.category] || '#64748b';
      return `<div class="flex items-start space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-indigo-500/50 transition-colors cursor-pointer group"><div class="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5" style="background:${cc}20;color:${cc}"><i class="fa-solid fa-file-pen text-sm"></i></div><div class="flex-1 min-w-0"><h4 class="text-sm font-medium text-white truncate group-hover:text-rose-400 transition-colors">${this._escapeHtml(note.title)}</h4><div class="flex items-center mt-1"><span class="text-xs text-gray-400 bg-dark-lighter px-2 py-0.5 rounded mr-2">${this._escapeHtml(note.category)}</span><span class="text-xs text-gray-500">修改${note.revision_count}次</span></div><div class="flex items-center justify-between mt-1"><span class="text-xs text-gray-500">${Utils.timeAgo(note.updated_at)}</span></div></div></div>`;
    }).join('');
  },
  updateRecentActivity() {
    const container = Utils.getElement('activity-list');
    if (!container) return;
    const activities = [];
    allNotes.forEach(note => {
      activities.push({
        type: 'create',
        title: note.title,
        time: note.created_at,
        icon: 'fa-plus',
        iconBg: 'bg-green-500/20',
        iconColor: 'text-green-400'
      });
      if (note.revision_count > 1 && note.updated_at > note.created_at + 60000) {
        activities.push({
          type: 'edit',
          title: note.title,
          time: note.updated_at,
          icon: 'fa-pencil',
          iconBg: 'bg-blue-500/20',
          iconColor: 'text-blue-400'
        });
      }
    });
    activities.sort((a, b) => b.time - a.time);
    const recent = activities.slice(0, 10);
    if (recent.length === 0) {
      container.innerHTML = '<div class="text-center py-4 text-gray-500 text-xs">暂无活动记录</div>';
      return;
    }
    container.innerHTML = recent.map(act => {
      const verb = act.type === 'create' ? '创建了笔记' : act.type === 'edit' ? '编辑了笔记' : '删除了笔记';
      return `<div class="flex items-start space-x-3">
        <div class="w-5 h-5 rounded-full ${act.iconBg} flex items-center justify-center ${act.iconColor} flex-shrink-0 mt-0.5"><i class="fa-solid ${act.icon} text-[10px]"></i></div>
        <div class="flex-1 min-w-0"><p class="text-sm text-gray-300 truncate">${verb} <span class="text-white font-medium">${DashboardUpdater._escapeHtml(act.title)}</span></p><p class="text-xs text-gray-500 mt-0.5">${Utils.timeAgo(act.time)}</p></div>
      </div>`;
    }).join('');
  },
  updateCategoryPieChart() {
    const catCount = {}, catColor = {};
    allCategories.forEach(cat => { catCount[cat.name] = 0; catColor[cat.name] = cat.color; });
    catCount['未分类'] = 0; catColor['未分类'] = '#64748b';
    allNotes.forEach(note => { const c = note.category || '未分类'; if (catCount[c] !== undefined) catCount[c]++; else { catCount[c] = 1; catColor[c] = '#64748b'; } });
    const labels = Object.keys(catCount), data = Object.values(catCount), colors = labels.map(l => catColor[l] || '#64748b');
    if (charts.categoryPie) { charts.categoryPie.data.labels = labels; charts.categoryPie.data.datasets[0].data = data; charts.categoryPie.data.datasets[0].backgroundColor = colors; charts.categoryPie.update(); }
  },
  updateTrendChart() {
    const monthMap = {}, now = new Date();
    for (let i = 5; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; monthMap[k] = { label: `${d.getMonth()+1}月`, count: 0, editCount: 0 }; }
    allNotes.forEach(note => { const d = new Date(note.created_at); const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; const keys = Object.keys(monthMap); if (monthMap[k]) { monthMap[k].count++; monthMap[k].editCount += (note.revision_count - 1); } else if (keys.length > 0) { monthMap[keys[0]].count++; monthMap[keys[0]].editCount += (note.revision_count - 1); } });
    const labels = Object.values(monthMap).map(m => m.label), createData = Object.values(monthMap).map(m => m.count), editData = Object.values(monthMap).map(m => m.editCount);
    if (charts.noteTrend) { charts.noteTrend.data.labels = labels; charts.noteTrend.data.datasets[0].data = createData; charts.noteTrend.data.datasets[1].data = editData; charts.noteTrend.update(); }
  },
  refreshAll() {
    this.updateStats();
    this.updateRecentUpdates();
    this.updateCategoryPieChart();
    this.updateTrendChart();
    this._updateCard('待保存草稿', DraftManager.getAll().filter(d => d.status !== 'saved').length);
    SidebarManager.renderCategories();
    ChartManager.initDashboardCharts();
  },
  async refreshTrashCount() {
    try {
      const res = await fetchTrashNotes(API_BASE, userId);
      if (res.ok) {
        const rawData = await res.json();
        this._updateCard('回收站', rawData.length || 0);
      }
    } catch (e) {}
  },
  populateDialog(dialogId) {
    switch (dialogId) {
      case 'total-notes-dialog': this._populateNotesDialog(); break;
      case 'total-categories-dialog': this._populateCategoriesDialog(); break;
      case 'total-tags-dialog': this._populateTagsDialog(); break;
      case 'drafts-dialog': DraftManager.refreshDisplay(); break;
      case 'trash-dialog': this._populateTrashDialog(); break;
      case 'recent-updates-dialog': this._populateRecentUpdatesDialog(); break;
    }
  },
  _populateRecentUpdatesDialog() {
    const container = Utils.getElement('recent-updates-content');
    if (!container) return;
    const sorted = [...allNotes].sort((a, b) => b.updated_at - a.updated_at);
    if (sorted.length === 0) { 
      container.innerHTML = '<div class="text-center text-gray-500 py-8 text-sm">暂无笔记数据</div>'; 
      return; 
    }
    const catColorMap = {};
    allCategories.forEach(cat => { catColorMap[cat.name] = cat.color; });
    let html = '<div class="grid grid-cols-2 gap-3">';
    sorted.forEach(note => {
      const cc = catColorMap[note.category] || '#64748b';
      html += `<div class="flex items-start space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-indigo-500/50 transition-colors cursor-pointer group" data-note-id="${note.id}">
        <div class="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5" style="background:${cc}20;color:${cc}"><i class="fa-solid fa-file-pen text-sm"></i></div>
        <div class="flex-1 min-w-0">
          <h4 class="text-sm font-medium text-white truncate group-hover:text-rose-400 transition-colors">${this._escapeHtml(note.title)}</h4>
          <div class="flex items-center mt-1">
            <span class="text-xs text-gray-400 bg-dark-lighter px-2 py-0.5 rounded mr-2">${this._escapeHtml(note.category)}</span>
            <span class="text-xs text-gray-500">修改${note.revision_count}次</span>
          </div>
          <div class="flex items-center justify-between mt-1">
            <span class="text-xs text-gray-500">${Utils.timeAgo(note.updated_at)}</span>
          </div>
        </div>
      </div>`;
    });
    html += '</div>';
    container.innerHTML = html;
    container.querySelectorAll('[data-note-id]').forEach(row => {
      row.addEventListener('click', function() {
        const noteId = this.getAttribute('data-note-id');
        _previewNote(noteId);
      });
    });
  },
  async _populateTrashDialog() {
    const container = Utils.getElement('trash-content');
    if (!container) return;
    try {
      const res = await fetchTrashNotes(API_BASE, userId);
      if (!res.ok) throw new Error('获取回收站失败');
      const rawData = await res.json();
      const decrypted = [];
      for (const note of rawData) {
        try {
          const title = await decrypt(note.title_cipher, masterKey);
          decrypted.push({ id: note.id, title: title || '未命名笔记', deleted_at: note.deleted_at });
        } catch (e) {
          decrypted.push({ id: note.id, title: '(加密内容)', deleted_at: note.deleted_at });
        }
      }
      if (decrypted.length === 0) {
        container.innerHTML = '<div class="text-center py-12"><div class="w-20 h-20 rounded-full bg-green-500/10 flex items-center justify-center mx-auto mb-4"><i class="fa-solid fa-trash-can-arrow-up text-green-400 text-3xl"></i></div><h3 class="text-white font-medium mb-2">回收站为空</h3><p class="text-gray-400 text-sm">您的回收站中没有任何笔记</p></div>';
        this._setTrashButtonsDisabled(true);
        this._updateCard('回收站', 0);
        return;
      }
      this._updateCard('回收站', decrypted.length);
      const noteCount = decrypted.length;
      container.innerHTML = decrypted.map(note => {
        const timeAgoStr = note.deleted_at ? Utils.timeAgo(note.deleted_at) : '未知';
        return `<div class="flex items-start space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-red-500/50 transition-colors group" data-note-id="${note.id}">
          <div class="w-7 h-7 rounded-lg bg-red-500/10 flex items-center justify-center text-red-400 flex-shrink-0 mt-0.5"><i class="fa-solid fa-trash text-sm"></i></div>
          <div class="flex-1 min-w-0">
            <h4 class="text-sm font-medium text-white truncate">${this._escapeHtml(note.title)}</h4>
            <div class="flex items-center mt-1">
              <span class="text-xs text-gray-500">删除于 ${timeAgoStr}</span>
            </div>
          </div>
          <div class="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity ml-2 flex-shrink-0">
            <button class="trash-restore-btn p-1.5 text-emerald-400 hover:text-white hover:bg-emerald-500/20 rounded transition-colors" data-note-id="${note.id}" title="恢复"><i class="fa-solid fa-rotate-left text-xs"></i></button>
            <button class="trash-permanent-delete-btn p-1.5 text-red-400 hover:text-white hover:bg-red-500/20 rounded transition-colors" data-note-id="${note.id}" title="永久删除"><i class="fa-solid fa-trash-can text-xs"></i></button>
          </div>
        </div>`;
      }).join('');
      this._setTrashButtonsDisabled(false);
      const self = this;
      container.querySelectorAll('.trash-restore-btn').forEach(btn => {
        btn.addEventListener('click', async function(e) {
          e.stopPropagation();
          const noteId = btn.getAttribute('data-note-id');
          try {
            const r = await restoreNote(API_BASE, userId, noteId);
            if (r.ok) {
              ToastManager.show('笔记已恢复', 'success');
              await DataLoader.loadAll();
              self._populateTrashDialog();
            } else {
              ToastManager.show('恢复失败', 'error');
            }
          } catch (e) {
            ToastManager.show('恢复失败: ' + e.message, 'error');
          }
        });
      });
      container.querySelectorAll('.trash-permanent-delete-btn').forEach(btn => {
        btn.addEventListener('click', async function(e) {
          e.stopPropagation();
          const noteId = btn.getAttribute('data-note-id');
          const noteTitle = btn.closest('[data-note-id]')?.querySelector('h4')?.textContent || '此笔记';
          if (!confirm(`确定要永久删除「${noteTitle}」吗？此操作不可撤销！`)) return;
          try {
            const r = await permanentDeleteNote(API_BASE, userId, noteId);
            if (r.ok) {
              ToastManager.show('笔记已永久删除', 'info');
              await DataLoader.loadAll();
              self._populateTrashDialog();
            } else {
              ToastManager.show('删除失败', 'error');
            }
          } catch (e) {
            ToastManager.show('删除失败: ' + e.message, 'error');
          }
        });
      });
      const dialog = container.closest('.dialog-content');
      if (!dialog) return;
      const restoreAllBtn = dialog.querySelector('.trash-restore-all-btn');
      if (restoreAllBtn) {
        restoreAllBtn.disabled = false;
        restoreAllBtn.addEventListener('click', async function(e) {
          if (!confirm(`确定要恢复全部 ${noteCount} 篇笔记吗？`)) return;
          for (const note of decrypted) {
            try { await restoreNote(API_BASE, userId, note.id); } catch(e) {}
          }
          ToastManager.show(`已恢复 ${noteCount} 篇笔记`, 'success');
          await DataLoader.loadAll();
          self._populateTrashDialog();
        });
      }
      const deleteAllBtn = dialog.querySelector('.trash-delete-all-btn');
      if (deleteAllBtn) {
        deleteAllBtn.disabled = false;
        deleteAllBtn.addEventListener('click', async function(e) {
          if (!confirm(`确定要永久删除全部 ${noteCount} 篇笔记吗？此操作不可撤销！`)) return;
          for (const note of decrypted) {
            try { await permanentDeleteNote(API_BASE, userId, note.id); } catch(e) {}
          }
          ToastManager.show(`已永久删除 ${noteCount} 篇笔记`, 'info');
          await DataLoader.loadAll();
          self._populateTrashDialog();
        });
      }
      const clearBtn = dialog.querySelector('.trash-clear-btn');
      if (clearBtn) {
        clearBtn.disabled = false;
        clearBtn.addEventListener('click', async function(e) {
          if (!confirm('确定要清空回收站吗？所有笔记将被永久删除，此操作不可撤销！')) return;
          try {
            await clearTrash(API_BASE, userId);
            ToastManager.show('回收站已清空', 'info');
            await DataLoader.loadAll();
            self._populateTrashDialog();
          } catch (e) {
            ToastManager.show('清空失败: ' + e.message, 'error');
          }
        });
      }
    } catch (e) {
      console.error('加载回收站失败:', e);
      container.innerHTML = '<div class="text-center py-8 text-red-400 text-sm">加载回收站失败</div>';
    }
  },
  _setTrashButtonsDisabled(disabled) {
    const dialog = Utils.getElement('trash-dialog');
    if (!dialog) return;
    ['trash-clear-btn', 'trash-restore-all-btn', 'trash-delete-all-btn'].forEach(cls => {
      const btn = dialog.querySelector('.' + cls);
      if (btn) btn.disabled = disabled;
    });
  },
  _populateNotesDialog(searchText, sortBy) {
    const container = Utils.getElement('total-notes-list');
    const countEl = Utils.getElement('total-notes-count');
    if (!container) return;
    const searchInput = Utils.getElement('total-notes-search');
    const sortSelect = Utils.getElement('total-notes-sort');
    const query = searchText !== undefined ? searchText : (searchInput ? searchInput.value.trim().toLowerCase() : '');
    const sort = sortBy || (sortSelect ? sortSelect.value : 'updated_desc');
    let filtered = allNotes;
    if (query) {
      filtered = allNotes.filter(n => 
        (n.title && n.title.toLowerCase().includes(query)) ||
        (n.category && n.category.toLowerCase().includes(query)) ||
        (n.tagsStr && n.tagsStr.toLowerCase().includes(query))
      );
    }
    const sorted = [...filtered].sort((a, b) => {
      switch (sort) {
        case 'updated_asc': return a.updated_at - b.updated_at;
        case 'created_desc': return b.created_at - a.created_at;
        case 'created_asc': return a.created_at - b.created_at;
        case 'title_asc': return (a.title || '').localeCompare(b.title || '');
        case 'title_desc': return (b.title || '').localeCompare(a.title || '');
        case 'updated_desc': default: return b.updated_at - a.updated_at;
      }
    });
    if (countEl) countEl.textContent = `(${sorted.length}/${allNotes.length})`;
    if (sorted.length === 0) {
      container.innerHTML = '<div class="text-center py-8 text-gray-400 text-sm">' + (query ? '没有找到匹配的笔记' : '暂无笔记') + '</div>';
      return;
    }
    const catColorMap = {};
    allCategories.forEach(cat => { catColorMap[cat.name] = cat.color; });
    container.innerHTML = sorted.map(note => {
      const cc = catColorMap[note.category] || '#64748b';
      const preview = note.content ? note.content.replace(/<[^>]*>/g, '').trim().substring(0, 50) : '';
      return `<div class="flex items-start space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-indigo-500/50 transition-colors cursor-pointer group" data-note-id="${note.id}">
        <div class="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5" style="background:${cc}20;color:${cc}"><i class="fa-solid fa-file-pen text-sm"></i></div>
        <div class="flex-1 min-w-0">
          <h4 class="text-sm font-medium text-white truncate group-hover:text-indigo-400 transition-colors">${DashboardUpdater._escapeHtml(note.title)}</h4>
          <p class="text-xs text-gray-400 mt-0.5 line-clamp-1">${DashboardUpdater._escapeHtml(preview)}</p>
          <div class="flex items-center gap-2 mt-1 flex-wrap">
            <span class="text-xs text-gray-400 bg-dark-lighter px-2 py-0.5 rounded">${DashboardUpdater._escapeHtml(note.category)}</span>
            <span class="text-xs text-gray-500">修改${note.revision_count}次</span>
            <span class="text-xs text-gray-500">${Utils.timeAgo(note.updated_at)}</span>
          </div>
        </div>
        <div class="flex items-center space-x-1 flex-shrink-0 mt-0.5">
          <button class="note-history-btn p-1.5 text-indigo-400 hover:text-white hover:bg-indigo-500/20 rounded transition-colors" data-note-id="${note.id}" title="历史版本"><i class="fa-solid fa-clock-rotate-left text-xs"></i></button>
          <button class="note-preview-btn p-1.5 text-indigo-400 hover:text-white hover:bg-indigo-500/20 rounded transition-colors" data-note-id="${note.id}" title="预览"><i class="fa-solid fa-eye text-xs"></i></button>
          <button class="note-delete-btn p-1.5 text-red-400 hover:text-white hover:bg-red-500/20 rounded transition-colors" data-note-id="${note.id}" title="删除"><i class="fa-solid fa-trash text-xs"></i></button>
        </div>
      </div>`;
    }).join('');
    container.querySelectorAll('.note-history-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const noteId = this.getAttribute('data-note-id');
        const note = allNotes.find(n => n.id === noteId);
        if (!note) { ToastManager.show('笔记不存在', 'error'); return; }
        showVersionHistory({
          apiBase: API_BASE,
          userId: userId,
          noteId: noteId,
          masterKey: masterKey,
          onRestore: (restored) => {
            ToastManager.show('版本内容已恢复，请记得保存', 'success');
            DataLoader.loadAll();
          }
        });
      });
    });
    container.querySelectorAll('.note-preview-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        _previewNote(this.getAttribute('data-note-id'));
      });
    });
    container.querySelectorAll('.note-delete-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const nid = this.getAttribute('data-note-id');
        const note = allNotes.find(n => n.id === nid);
        if (!confirm(`确定要删除笔记「${note ? note.title : '未知'}」吗？`)) return;
        (async () => {
          try {
            const res = await apiDeleteNote(API_BASE, userId, nid);
            if (res.ok) {
              EventLogger.log('delete', `删除笔记: ${note ? note.title : nid} (前端→后端→D1)`, '管理员', '成功');
              ToastManager.show('笔记已删除到回收站', 'success');
              await DataLoader.loadAll();
              DashboardUpdater._populateNotesDialog();
            } else {
              ToastManager.show('删除失败', 'error');
            }
          } catch (e) { ToastManager.show('删除失败: ' + e.message, 'error'); }
        })();
      });
    });
    container.querySelectorAll('[data-note-id]').forEach(row => {
      row.addEventListener('click', function(e) {
        if (e.target.closest('button')) return;
        _previewNote(this.getAttribute('data-note-id'));
      });
    });
  },
  initTotalNotesDialogEvents() {
    const searchInput = Utils.getElement('total-notes-search');
    const sortSelect = Utils.getElement('total-notes-sort');
    if (searchInput) {
      let debounceTimer;
      searchInput.addEventListener('input', function() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => DashboardUpdater._populateNotesDialog(), 200);
      });
    }
    if (sortSelect) {
      sortSelect.addEventListener('change', function() {
        DashboardUpdater._populateNotesDialog();
      });
    }
  },
  _populateCategoriesDialog() {
    const container = Utils.getElement('total-categories-content');
    if (!container) return;
    if (allCategories.length === 0) { container.innerHTML = '<div class="text-center text-gray-500 py-8 text-sm">暂无分类</div>'; return; }
    const colorList = ['#3b82f6','#a855f7','#ec4899','#f97316','#10b981','#8b5cf6','#f59e0b','#06b6d4'];
    const catCount = {}; allNotes.forEach(note => { const c = note.category || '未分类'; catCount[c] = (catCount[c] || 0) + 1; });
    container.innerHTML = allCategories.map((cat, i) => {
      const color = cat.color || colorList[i % colorList.length];
      const count = catCount[cat.name] || 0;
      return `<div class="flex items-center space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-indigo-500/50 transition-colors cursor-pointer group" data-cat-name="${this._escapeHtml(cat.name)}">
        <span class="w-3 h-3 rounded-full flex-shrink-0" style="background:${color}"></span>
        <div class="flex-1 min-w-0">
          <h4 class="text-sm font-medium text-white truncate" title="${this._escapeHtml(cat.name)} (点击查看笔记)">${this._escapeHtml(cat.name)}</h4>
        </div>
        <span class="text-xs text-gray-400 bg-dark-lighter px-2 py-0.5 rounded">${count} 篇</span>
        <button class="cat-edit-btn p-1.5 text-gray-500 hover:text-indigo-400 hover:bg-dark-lighter rounded transition-colors opacity-0 group-hover:opacity-100" data-cat-id="${cat.id}" data-cat-name="${this._escapeHtml(cat.name)}" title="编辑分类"><i class="fa-solid fa-pen text-xs"></i></button>
        <button class="cat-delete-btn p-1.5 text-gray-500 hover:text-red-400 hover:bg-dark-lighter rounded transition-colors opacity-0 group-hover:opacity-100" data-cat-id="${cat.id}" title="删除分类"><i class="fa-solid fa-trash text-xs"></i></button>
      </div>`;
    }).join('');
    container.querySelectorAll('[data-cat-name]').forEach(row => {
      row.addEventListener('click', function(e) {
        if (e.target.closest('button')) return;
        const catName = this.getAttribute('data-cat-name');
        _showCategoryNotes(catName);
      });
    });
    container.querySelectorAll('.cat-edit-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const catId = this.getAttribute('data-cat-id');
        const catName = this.getAttribute('data-cat-name');
        DialogManager.closeAll();
        _openEditCategoryDialog(catId, catName);
      });
    });
    container.querySelectorAll('.cat-delete-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const catId = this.getAttribute('data-cat-id');
        if (confirm('确认删除此分类？该操作不可撤销。')) {
          _deleteCategory(catId);
        }
      });
    });
  },
  _populateTagsDialog() {
    const container = Utils.getElement('total-tags-content');
    if (!container) return;
    const tagMap = {};
    allNotes.forEach(note => {
      if (note.tags && note.tags.length > 0) {
        note.tags.forEach(t => {
          const tag = t.trim();
          if (tag && !tag.startsWith('__meta:')) {
            tagMap[tag] = (tagMap[tag] || 0) + 1;
          }
        });
      }
    });
    const tagNames = Object.keys(tagMap);
    if (tagNames.length === 0) {
      container.innerHTML = '<div class="text-center py-12"><div class="w-20 h-20 rounded-full bg-blue-500/10 flex items-center justify-center mx-auto mb-4"><i class="fa-solid fa-tag text-blue-400 text-3xl"></i></div><h3 class="text-white font-medium mb-2">暂无标签</h3><p class="text-gray-400 text-sm">您的标签列表为空</p></div>';
      return;
    }
    container.innerHTML = tagNames.map(tag => `<div class="flex items-center space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-indigo-500/50 transition-colors group" data-tag-name="${this._escapeHtml(tag)}">
      <div class="w-7 h-7 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-400 flex-shrink-0"><i class="fa-solid fa-tag text-sm"></i></div>
      <div class="flex-1 min-w-0"><h4 class="text-sm font-medium text-white truncate">${this._escapeHtml(tag)} <span class="text-xs text-gray-400 ml-1">(${tagMap[tag]})</span></h4></div>
      <div class="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity ml-2 flex-shrink-0">
        <button class="tag-edit-btn p-1.5 text-indigo-400 hover:text-white hover:bg-indigo-500/20 rounded transition-colors" data-tag-name="${this._escapeHtml(tag)}" title="编辑标签"><i class="fa-solid fa-pen text-xs"></i></button>
        <button class="tag-delete-btn p-1.5 text-red-400 hover:text-white hover:bg-red-500/20 rounded transition-colors" data-tag-name="${this._escapeHtml(tag)}" title="删除标签"><i class="fa-solid fa-trash text-xs"></i></button>
      </div>
    </div>`).join('');
    container.querySelectorAll('.tag-edit-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const tagName = this.getAttribute('data-tag-name');
        _openEditTagDialog(tagName);
      });
    });
    container.querySelectorAll('.tag-delete-btn').forEach(btn => {
      btn.addEventListener('click', async function(e) {
        e.stopPropagation();
        const tagName = this.getAttribute('data-tag-name');
        if (!confirm(`确认要删除标签「${tagName}」吗？此操作将把该标签对应的所有笔记移入回收站。`)) return;
        const taggedNotes = allNotes.filter(n => n.tags && n.tags.includes(tagName));
        if (taggedNotes.length === 0) {
          ToastManager.show('未找到包含此标签的笔记', 'info');
          return;
        }
        let successCount = 0;
        for (const note of taggedNotes) {
          try {
            const res = await apiDeleteNote(API_BASE, userId, note.id);
            if (res.ok) successCount++;
          } catch (e) {}
        }
        if (successCount > 0) {
          ToastManager.show(`已将标签「${tagName}」对应的 ${successCount} 篇笔记移入回收站`, 'success');
          await DataLoader.loadAll();
          DashboardUpdater.refreshAll();
          DashboardUpdater._populateTagsDialog();
        } else {
          ToastManager.show('删除失败', 'error');
        }
      });
    });
  },
  _escapeHtml(text) { const div = document.createElement('div'); div.textContent = text; return div.innerHTML; }
};

// ====================== 去重工具 ======================
const DedupUtil = {
  generateUniqueName(baseName, existingNames) {
    if (!existingNames.includes(baseName)) return baseName;
    let suffix = 1;
    let newName = baseName + suffix;
    while (existingNames.includes(newName)) {
      suffix++;
      newName = baseName + suffix;
    }
    return newName;
  }
};

// ====================== 笔记编辑器 ======================
const NoteEditor = {
  populateCategories() {
    const select = Utils.getElement('new-note-category');
    if (!select) return;
    select.innerHTML = '<option value="">未分类</option>';
    // 使用分类ID作为value，与经典版保持一致（经典版使用cat.id）
    allCategories.forEach(cat => { const opt = document.createElement('option'); opt.value = cat.id; opt.dataset.catId = cat.id; opt.textContent = cat.name; select.appendChild(opt); });
  },
  _initTagDropdown() {
    const select = Utils.getElement('tag-select-dropdown');
    if (!select) return;
    const tagSet = new Set();
    allNotes.forEach(n => {
      if (n.tags && n.tags.length > 0) {
        n.tags.forEach(t => { if (t.trim()) tagSet.add(t.trim()); });
      }
    });
    const drafts = DraftManager.getAll();
    drafts.forEach(d => { if (d.title) tagSet.add(d.title); });
    const tags = Array.from(tagSet).sort();
    select.innerHTML = '<option value="">选标签</option>';
    tags.forEach(tag => {
      const opt = document.createElement('option');
      opt.value = tag;
      opt.textContent = tag;
      select.appendChild(opt);
    });
    select.addEventListener('change', function() {
      const tag = this.value;
      if (!tag) return;
      const input = Utils.getElement('new-note-tags');
      if (!input) return;
      const currentTags = input.value.split(',').map(t => t.trim()).filter(Boolean);
      if (!currentTags.includes(tag)) {
        currentTags.push(tag);
        input.value = currentTags.join(', ');
      }
      this.value = '';
      input.focus();
    });
  },
  _escapeHtml(text) { const div = document.createElement('div'); div.textContent = text; return div.innerHTML; },
  resetEditor() {
    const title = Utils.getElement('new-note-title'); const editor = Utils.getElement('new-note-editor'); const tags = Utils.getElement('new-note-tags');
    if (title) title.value = ''; if (editor) editor.innerHTML = ''; if (tags) tags.value = '';
    const si = Utils.getElement('share-link-input'); if (si) si.value = '';
    const ss = Utils.getElement('share-status'); if (ss) { ss.classList.add('hidden'); ss.textContent = ''; }
    const od = Utils.getElement('save-options-dialog'); if (od) od.style.display = 'none';
    const sd = Utils.getElement('share-dialog'); if (sd) sd.style.display = 'none';
    this._initTagDropdown();
  },
  _getEditorData() {
    const title = Utils.getElement('new-note-title'), editor = Utils.getElement('new-note-editor');
    const catSelect = Utils.getElement('new-note-category'), tagsInput = Utils.getElement('new-note-tags');
    if (!title || !editor) return null;
    const titleText = title.value.trim(), contentHtml = editor.innerHTML.trim();
    const category = catSelect ? catSelect.value : '未分类', tags = tagsInput ? tagsInput.value.trim() : '';
    if (!titleText) { ToastManager.show('请输入笔记标题', 'error'); return null; }
    if (!contentHtml) { ToastManager.show('请输入笔记内容', 'error'); return null; }
    if (!userId || !masterKey) { ToastManager.show('请先登录', 'error'); return null; }
    return { titleText, contentHtml, category, tags };
  },
  _saveToLocalDraft(data) {
    const draft = { id: Date.now().toString(36) + Math.random().toString(36).substring(2,6), title: data.titleText, content: data.contentHtml, category: data.category, tags: data.tags, createdAt: Date.now(), updatedAt: Date.now(), status: 'draft', statusText: '草稿' };
    DraftManager.save(draft); return draft;
  },
  async saveNote(type) {
    if (!type) { const od = Utils.getElement('save-options-dialog'); if (od) od.style.display = 'flex'; return; }
    const data = this._getEditorData();
    if (!data) return;
    const isEditing = !!window._editingNoteId;
    let noteId;
    if (isEditing) {
      noteId = window._editingNoteId;
    } else {
      const existingTitles = new Set(allNotes.map(n => n.title).filter(Boolean));
      data.titleText = DedupUtil.generateUniqueName(data.titleText, Array.from(existingTitles));
      const titleInput = Utils.getElement('new-note-title');
      if (titleInput) titleInput.value = data.titleText;
      noteId = crypto.randomUUID();
    }
    if (type === 'draft') {
      this._saveToLocalDraft(data);
      CurrentEditorState.clear();
      ToastManager.show('草稿已保存到草稿箱 ✓', 'success');
      LogManager.success('草稿已保存到本地');
      DialogManager.closeAll(); this.resetEditor(); DraftManager.refreshDisplay();
      return;
    }
    const localDraft = this._saveToLocalDraft(data);
    try {
      // 并行加密所有字段（减少 3-4 倍加密时间）
      const tagsArray = data.tags ? data.tags.split(',').map(t => t.trim()).filter(Boolean) : [];
      const tagsData = tagsArray.length > 0 ? JSON.stringify(tagsArray) : '';
      const [titleCipher, contentCipher, categoryCipher, tagsCipher] = await Promise.all([
        encrypt(data.titleText, masterKey),
        encrypt(data.contentHtml, masterKey),
        encrypt(data.category, masterKey),
        tagsData ? encrypt(tagsData, masterKey) : Promise.resolve('')
      ]);
      // 🚀 现代版使用 v2 API 保存笔记
      // 创建时必须传递 id（后端需要 id 来 INSERT）
      const noteBody = { id: noteId, title_cipher: titleCipher, ciphertext: contentCipher, category_cipher: categoryCipher, tags_cipher: tagsCipher };
      const res = isEditing
        ? await updateNoteV2(API_BASE, userId, noteId, noteBody)
        : await createNoteV2(API_BASE, userId, noteBody);
      if (res.ok) {
        DraftManager.remove(localDraft.id);
        CurrentEditorState.clear();
      ToastManager.show('笔记已保存并加密到云端 ✓', 'success');
      LogManager.success('笔记保存成功');
      EventLogger.log(isEditing ? 'edit' : 'create', `笔记${isEditing ? '更新' : '创建'}成功: ${data.titleText} (v2 API)`, '管理员', '成功');
      DialogManager.closeAll(); this.resetEditor(); 
      // 清除 IndexedDB 缓存，确保下次 loadAll 从后端获取最新数据
      await clearAllCache();
      await DataLoader.loadAll(); DraftManager.refreshDisplay();
      } else {
        const err = await res.json().catch(() => ({ err: res.statusText })); 
        localDraft.statusText = '保存失败: ' + (err.err || '未知错误'); 
        DraftManager.update(localDraft);
        ToastManager.show('保存失败，内容已保存到草稿箱', 'warning'); DraftManager.refreshDisplay();
      }
    } catch (e) {
      console.error('保存失败:', e); localDraft.statusText = '保存失败: ' + e.message; DraftManager.update(localDraft);
      ToastManager.show('保存失败，内容已保存到草稿箱', 'warning'); DraftManager.refreshDisplay();
    }
  },
  async generateShareLink() {
    const input = Utils.getElement('share-link-input'), status = Utils.getElement('share-status');
    if (!input || !status) return;
    const key = Math.random().toString(36).substring(2,10) + Math.random().toString(36).substring(2,6);
    input.value = `${window.location.origin}/share/${key}`;
    status.textContent = '分享链接已生成！'; status.className = 'text-sm text-emerald-400'; status.classList.remove('hidden');
    ToastManager.show('分享链接已生成', 'success');
  }
};

// ====================== 草稿管理器 ======================
const DRAFT_KEY = 'encrypted_notes_drafts';
const DraftManager = {
  /** 扫描经典版格式的草稿键（draft_${userId}_note_* 和 draft_${userId}_new_note） */
  _getClassicDraftKeys() {
    const keys = [];
    if (!userId) return keys;
    const prefix = `draft_${userId}_`;
    for (const key of Object.keys(localStorage)) {
      if (key === `${prefix}new_note` || (key.startsWith(`${prefix}note_`) && key.length > prefix.length + 5)) {
        keys.push(key);
      }
    }
    return keys;
  },
  /** 去除重复键（现代版已导入的经典草稿） */
  _cleanDuplicateClassicKeys(classicIds) {
    const drafts = (() => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]'); } catch { return []; } })();
    const imported = drafts.filter(d => d._classicKey);
    for (const d of imported) {
      const idx = classicIds.indexOf(d._classicKey);
      if (idx >= 0) classicIds.splice(idx, 1);
    }
    return classicIds;
  },
  /** 获取所有草稿（合并现代格式 + 经典格式标记） */
  getAll() {
    let all = (() => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]'); } catch { return []; } })();
    // 扫描经典版草稿键
    let classicKeys = this._getClassicDraftKeys();
    classicKeys = this._cleanDuplicateClassicKeys(classicKeys);
    if (classicKeys.length > 0) {
      for (const key of classicKeys) {
        all.push({
          id: 'legacy_' + btoa(key).replace(/[^a-zA-Z0-9]/g, '').substring(0, 20),
          noteId: key.includes('_note_') ? key.split('_note_')[1] : null,
          title: key.endsWith('_new_note') ? '(经典版新建草稿)' : '(经典版编辑草稿)',
          content: '', category: '', tags: '',
          createdAt: Date.now(), updatedAt: Date.now(),
          status: 'legacy', statusText: '经典版草稿',
          _classicKey: key
        });
      }
    }
    return all;
  },
  save(draft) { const d = this.getAll(); d.unshift(draft); localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); },
  update(ud) { const d = this.getAll().map(x => x.id === ud.id ? {...x, ...ud} : x); localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); },
  markAsSaved(id) { this.update({ id, status:'saved', statusText:'已保存到云端' }); },
  remove(id) { const d = this.getAll().filter(x => x.id !== id); localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); },
  clear() { localStorage.removeItem(DRAFT_KEY); },
  refreshDisplay() {
    const container = Utils.getElement('drafts-content');
    if (!container) return;
    const drafts = this.getAll().filter(d => d.status !== 'saved');
    const countEl = Utils.getElement('drafts-count');
    if (countEl) countEl.textContent = `(${drafts.length})`;
    if (drafts.length === 0) {
      container.innerHTML = `<div class="text-center py-12"><div class="w-20 h-20 rounded-full bg-cyan-500/10 flex items-center justify-center mx-auto mb-4"><i class="fa-solid fa-pen-nib text-cyan-400 text-3xl"></i></div><h3 class="text-white font-medium mb-2">暂无草稿</h3><p class="text-gray-400 text-sm">您没有未保存的草稿</p></div>`;
      const ce = Utils.queryAll('.animate-count'); if (ce.length >= 4) { ce[3].textContent = '0'; }
      return;
    }
    const unsavedCount = drafts.length;
    const ce = Utils.queryAll('.animate-count'); if (ce.length >= 4) { ce[3].textContent = unsavedCount; ce[3].setAttribute('data-target', unsavedCount); }
    const sc = { draft:'text-amber-400 bg-amber-500/10', failed:'text-red-400 bg-red-500/10', saved:'text-emerald-400 bg-emerald-500/10' };
    const si = { draft:'fa-pen-nib', failed:'fa-triangle-exclamation', saved:'fa-check' };
    container.innerHTML = drafts.slice(0, 20).map(d => {
      const c = sc[d.status]||'text-gray-400 bg-gray-500/10', icon = si[d.status]||'fa-file';
      const t = new Date(d.updatedAt).toLocaleString('zh-CN', {hour12:false});
      const preview = d.content ? d.content.replace(/<[^>]*>/g,'').substring(0,80) : '';
      return `<div class="bg-dark rounded-lg p-4 border border-dark-lighter hover:border-indigo-500/50 transition-colors"><div class="flex items-start justify-between"><div class="flex-1 min-w-0"><h3 class="text-white font-medium mb-1 truncate">${NoteEditor._escapeHtml(d.title)}</h3><p class="text-gray-400 text-sm mb-2 line-clamp-2">${NoteEditor._escapeHtml(preview)}</p><div class="flex items-center text-xs text-gray-500 flex-wrap gap-1"><span>${t}</span><span class="mx-1">•</span><span>${NoteEditor._escapeHtml(d.category)}</span></div><div class="mt-1"><span class="inline-flex items-center gap-1 px-2 py-0.5 ${c} rounded text-xs"><i class="fa-solid ${icon}"></i>${NoteEditor._escapeHtml(d.statusText)}</span></div></div><div class="flex items-center space-x-2 ml-4 flex-shrink-0"><button class="draft-retry-btn p-2 text-indigo-400 hover:text-white hover:bg-dark-lighter rounded transition-colors" data-id="${d.id}" title="重新保存"><i class="fa-solid fa-rotate"></i></button><button class="draft-delete-btn p-2 text-gray-400 hover:text-red-400 hover:bg-dark-lighter rounded transition-colors" data-id="${d.id}" title="删除草稿"><i class="fa-solid fa-trash"></i></button></div></div></div>`;
    }).join('');
    container.querySelectorAll('.draft-retry-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        const drafts = DraftManager.getAll(); const draft = drafts.find(d => d.id === this.getAttribute('data-id'));
        if (!draft) return;
        const title = Utils.getElement('new-note-title'), editor = Utils.getElement('new-note-editor'), catSelect = Utils.getElement('new-note-category'), tagsInput = Utils.getElement('new-note-tags');
        if (title) title.value = draft.title; if (editor) editor.innerHTML = draft.content;
        if (catSelect) catSelect.value = draft.category || '未分类'; if (tagsInput) tagsInput.value = draft.tags || '';
        DialogManager.closeAll(); const nd = Utils.getElement('new-note-dialog'); if (nd) { nd.style.display = 'flex'; NoteEditor._initTagDropdown(); }
      });
    });
    container.querySelectorAll('.draft-delete-btn').forEach(btn => {
      btn.addEventListener('click', function() { if (confirm('确认删除此草稿？')) { DraftManager.remove(this.getAttribute('data-id')); DraftManager.refreshDisplay(); ToastManager.show('草稿已删除', 'info'); } });
    });
  }
};

// ====================== 编辑器自动暂存 ======================
window._editingNoteId = null;
const EDITOR_STATE_KEY = 'encrypted_notes_current_editor';
const CurrentEditorState = {
  _saveTimer: null,
  save() {
    const title = Utils.getElement('new-note-title');
    const editor = Utils.getElement('new-note-editor');
    const catSelect = Utils.getElement('new-note-category');
    const tagsInput = Utils.getElement('new-note-tags');
    if (!title || !editor) return;
    const titleText = title.value.trim();
    const contentHtml = editor.innerHTML.trim();
    if (!titleText && !contentHtml) return;
    const state = {
      title: title.value,
      content: editor.innerHTML,
      category: catSelect ? catSelect.value : '未分类',
      tags: tagsInput ? tagsInput.value : '',
      editingNoteId: window._editingNoteId || null,
      savedAt: Date.now()
    };
    localStorage.setItem(EDITOR_STATE_KEY, JSON.stringify(state));
  },
  get() {
    try {
      const raw = localStorage.getItem(EDITOR_STATE_KEY);
      if (!raw) return null;
      const state = JSON.parse(raw);
      if (state.savedAt && Date.now() - state.savedAt > 86400000) {
        this.clear();
        return null;
      }
      return state;
    } catch { return null; }
  },
  clear() {
    localStorage.removeItem(EDITOR_STATE_KEY);
  },
  restoreToEditor() {
    const state = this.get();
    if (!state) return false;
    const title = Utils.getElement('new-note-title');
    const editor = Utils.getElement('new-note-editor');
    const catSelect = Utils.getElement('new-note-category');
    const tagsInput = Utils.getElement('new-note-tags');
    if (title) title.value = state.title || '';
    if (editor) editor.innerHTML = state.content || '';
    if (catSelect) catSelect.value = state.category || '未分类';
    if (tagsInput) tagsInput.value = state.tags || '';
    if (state.editingNoteId) window._editingNoteId = state.editingNoteId;
    return true;
  },
  startAutoSave() {
    const editor = Utils.getElement('new-note-editor');
    const title = Utils.getElement('new-note-title');
    if (!editor || !title) return;
    const handler = () => {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.save(), 800);
    };
    editor.addEventListener('input', handler);
    title.addEventListener('input', handler);
  }
};

// ====================== 版本切换 ======================
function switchToClassic() {
  LoadingOverlay.show('正在切换到经典版', '请稍候，正在加载经典界面...');
  setTimeout(() => { window.location.href = '/classic'; }, 300);
}
window.switchToClassic = switchToClassic;

// ====================== 弹窗管理 ======================
const DialogManager = {
  open(dialogId) { const d = Utils.getElement(dialogId); if (d) { d.style.display = 'flex'; LogManager.info(`打开${dialogId}`); } },
  closeAll(skipEditorSave) {
    const editorDialog = Utils.getElement('new-note-dialog');
    if (!skipEditorSave && editorDialog && editorDialog.style.display === 'flex') {
      const title = Utils.getElement('new-note-title');
      const editor = Utils.getElement('new-note-editor');
      if (title && editor && (title.value.trim() || editor.innerHTML.trim())) {
        CurrentEditorState.save();
      }
    }
    window._editingNoteId = null;
    Utils.queryAll('.dialog-overlay').forEach(d => d.style.display = 'none');
    LogManager.info('关闭所有对话框');
  },
  close(el) { const o = el.closest('.dialog-overlay'); if (o) { o.style.display = 'none'; } }
};

// ====================== 个人资料 ======================
const ProfileManager = {
  openDialog() {
    const dialog = Utils.getElement('profile-dialog');
    if (!dialog) return;
    const uid = sessionStorage.getItem('userId') || '-';
    const usernameEl = Utils.getElement('profile-username');
    const userIdEl = Utils.getElement('profile-user-id');
    const userIdDisplayEl = Utils.getElement('profile-userid-display');
    const keyStatusEl = Utils.getElement('profile-key-status');
    if (usernameEl) usernameEl.textContent = '管理员';
    if (userIdEl) userIdEl.textContent = `用户ID: ${uid.substring(0, 8)}...`;
    if (userIdDisplayEl) userIdDisplayEl.textContent = uid;
    if (keyStatusEl) keyStatusEl.textContent = '已登录';
    dialog.style.display = 'flex';
    LogManager.info('打开个人资料');
  }
};

// ====================== 退出登录 ======================
const LogoutManager = {
  async logout() {
    if (!confirm('确定要退出登录吗？')) return;
    sessionStorage.removeItem('userId');
    sessionStorage.removeItem('masterKey');
    sessionStorage.removeItem('authToken');
    sessionStorage.removeItem('isLoggedIn');
    localStorage.removeItem('isLoggedIn');
    localStorage.removeItem('encrypted_notes_drafts');
    // 清除 IndexedDB 缓存（防止其他用户看到数据）
    try { await clearAllCache(); } catch (e) {}
    ToastManager.show('已退出登录', 'info');
    LogManager.info('用户退出登录');
    setTimeout(() => {
      window.location.href = '/modern/login.html';
    }, 500);
  }
};

// ====================== 侧边栏分类渲染 ======================
const SidebarManager = {
  renderCategories() {
    const container = Utils.getElement('sidebar-categories');
    if (!container) return;
    const colorList = ['#3b82f6','#a855f7','#ec4899','#f97316','#10b981','#8b5cf6','#f59e0b','#06b6d4'];
    if (allCategories.length === 0) {
      container.innerHTML = '<h3 class="text-xs uppercase text-gray-500 font-semibold mb-2 px-3">分类</h3><div class="text-gray-500 text-xs px-3 py-2">暂无分类</div>';
      return;
    }
    let html = '<h3 class="text-xs uppercase text-gray-500 font-semibold mb-2 px-3 flex items-center justify-between"><span>分类</span><button class="sidebar-add-cat-btn text-indigo-400 hover:text-indigo-300 transition-colors" title="新建分类"><i class="fa-solid fa-plus text-xs"></i></button></h3>';
    allCategories.forEach((cat, i) => {
      const color = cat.color || colorList[i % colorList.length];
      html += `<div class="group flex items-center px-3 py-2 rounded-lg text-gray-400 hover:bg-dark-lighter hover:text-white transition-all sidebar-cat-link" data-cat-name="${NoteEditor._escapeHtml(cat.name)}" data-cat-id="${cat.id}" data-cat-color="${color}" style="cursor:pointer">
        <span class="w-2 h-2 rounded-full flex-shrink-0" style="background:${color}"></span>
        <span class="text-sm truncate flex-1 ml-3">${NoteEditor._escapeHtml(cat.name)}</span>
        <div class="flex items-center space-x-0.5 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0 ml-1">
          <button class="sidebar-cat-rename-btn p-1 text-gray-500 hover:text-indigo-400 hover:bg-dark-lighter rounded transition-colors" data-cat-id="${cat.id}" data-cat-name="${NoteEditor._escapeHtml(cat.name)}" title="重命名"><i class="fa-solid fa-pen text-[10px]"></i></button>
          <button class="sidebar-cat-delete-btn p-1 text-gray-500 hover:text-red-400 hover:bg-dark-lighter rounded transition-colors" data-cat-id="${cat.id}" title="删除分类"><i class="fa-solid fa-trash text-[10px]"></i></button>
        </div>
      </div>`;
    });
    container.innerHTML = html;
    container.querySelectorAll('.sidebar-cat-link').forEach(link => {
      link.addEventListener('click', function(e) {
        if (e.target.closest('button')) return;
        e.preventDefault();
        const catName = this.getAttribute('data-cat-name');
        const dialog = Utils.getElement('category-dialog');
        if (dialog) {
          ChartManager.updateCategoryDetail(catName);
          dialog.style.display = 'flex';
          dialog.style.zIndex = '9999';
        }
      });
    });
    container.querySelectorAll('.sidebar-cat-rename-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const catId = this.getAttribute('data-cat-id');
        const catName = this.getAttribute('data-cat-name');
        _openEditCategoryDialog(catId, catName);
      });
    });
    container.querySelectorAll('.sidebar-cat-delete-btn').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const catId = this.getAttribute('data-cat-id');
        if (confirm('确认删除此分类？该操作不可撤销。')) {
          _deleteCategory(catId);
        }
      });
    });
    const addBtn = container.querySelector('.sidebar-add-cat-btn');
    if (addBtn) {
      addBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        _openNewCategoryDialog();
      });
    }
  }
};

// ====================== 图表管理 ======================
const ChartManager = {
  initAll() {
    if (typeof Chart === 'undefined') return;
    this.destroyAll(); charts = {};
    this.createTrendChart(); this.createCategoryPieChart(); this.createDetailPieChart(); this.createActivityChart(); this.createTagChart(); this.createLengthChart(); this.createEditTimeChart();
    DashboardUpdater.updateTrendChart(); DashboardUpdater.updateCategoryPieChart();
  },
  /** Only init Dashboard charts (trend + pie), used for initial load */
  initDashboardCharts() {
    if (typeof Chart === 'undefined') return;
    this.destroyAll(); charts = {};
    this.createTrendChart(); this.createCategoryPieChart(); this.createDetailPieChart();
    DashboardUpdater.updateTrendChart(); DashboardUpdater.updateCategoryPieChart();
  },
  /** Init analysis page charts (activity/tag/length/editTime), lazy-load */
  initAnalysisCharts() {
    if (typeof Chart === 'undefined') return;
    this.createActivityChart(); this.createTagChart(); this.createLengthChart(); this.createEditTimeChart();
  },
  destroyAll() { Object.values(charts).forEach(c => { try { c.destroy(); } catch(e) {} }); },
  createTrendChart() {
    const ctx = Utils.getElement('noteTrendChart'); if (!ctx) return;
    const now = new Date(); const labels = []; for (let i=5;i>=0;i--) { const d=new Date(now.getFullYear(),now.getMonth()-i,1); labels.push(`${d.getMonth()+1}月`); }
    charts.noteTrend = new Chart(ctx.getContext('2d'), { type:'line', data:{ labels, datasets:[{ label:'创建笔记数', data:[0,0,0,0,0,0], borderColor:CONFIG.CHART_COLORS.secondary, backgroundColor:'rgba(139,92,246,0.1)', fill:true, tension:0.4, pointBackgroundColor:CONFIG.CHART_COLORS.secondary, pointBorderColor:'#fff', pointBorderWidth:2, pointRadius:5 },{ label:'修改次数', data:[0,0,0,0,0,0], borderColor:CONFIG.CHART_COLORS.cyan, backgroundColor:'rgba(6,182,212,0.1)', fill:true, tension:0.4, pointBackgroundColor:CONFIG.CHART_COLORS.cyan, pointBorderColor:'#fff', pointBorderWidth:2, pointRadius:5 }] }, options:{ ...CONFIG.CHART_DEFAULTS } });
  },
  createCategoryPieChart() {
    const ctx = Utils.getElement('categoryPieChart'); if (!ctx) return;
    charts.categoryPie = new Chart(ctx.getContext('2d'), { type:'doughnut', data:{ labels:['加载中...'], datasets:[{ data:[1], backgroundColor:['#64748b'], borderWidth:0 }] }, options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{position:'bottom',labels:{color:'#94a3b8',padding:15,font:{size:11}}}}, cutout:'65%' } });
  },
  createDetailPieChart() {
    const ctx = Utils.getElement('categoryDetailPieChart'); if (!ctx) return;
    charts.categoryDetailPie = new Chart(ctx.getContext('2d'), { type:'doughnut', data:{ labels:['全部笔记','其他分类'], datasets:[{ data:[allNotes.length||0,0], backgroundColor:['#6366f1','#334155'], borderWidth:0 }] }, options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{position:'bottom',labels:{color:'#94a3b8',padding:15,font:{size:11}}}}, cutout:'65%' } });
  },
  createActivityChart() {
    const ctx = Utils.getElement('activityChart'); if (!ctx) return;
    const dayNames = ['周日','周一','周二','周三','周四','周五','周六']; const dayCount = [0,0,0,0,0,0,0];
    allNotes.forEach(note => { const d = new Date(note.updated_at); dayCount[d.getDay()] += note.revision_count; });
    charts.activity = new Chart(ctx.getContext('2d'), { type:'bar', data:{ labels:dayNames, datasets:[{ label:'编辑次数', data:dayCount, backgroundColor:'rgba(99,102,241,0.7)', borderRadius:4 }] }, options:{ ...CONFIG.CHART_DEFAULTS } });
  },
  createTagChart() {
    const ctx = Utils.getElement('tagChart'); if (!ctx) return;
    const catNotes = {}; allNotes.forEach(note => { const c = note.category||'未分类'; catNotes[c] = (catNotes[c]||0)+1; });
    const labels = Object.keys(catNotes), data = Object.values(catNotes);
    charts.tag = new Chart(ctx.getContext('2d'), { type:'polarArea', data:{ labels:labels.length>0?labels:['暂无数据'], datasets:[{ data:data.length>0?data:[1], backgroundColor:['rgba(99,102,241,0.7)','rgba(139,92,246,0.7)','rgba(236,72,153,0.7)','rgba(249,115,22,0.7)','rgba(16,185,129,0.7)','rgba(139,92,246,0.7)'], borderWidth:0 }] }, options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{position:'bottom',labels:{color:'#94a3b8',padding:15,font:{size:11}}}} } });
  },
  createLengthChart() {
    const ctx = Utils.getElement('lengthChart'); if (!ctx) return;
    const ranges = ['<100字','100-500字','500-1000字','1000-2000字','>2000字']; const counts = [0,0,0,0,0];
    allNotes.forEach(note => { const l = note.content?note.content.length:0; if (l<100) counts[0]++; else if (l<500) counts[1]++; else if (l<1000) counts[2]++; else if (l<2000) counts[3]++; else counts[4]++; });
    charts.length = new Chart(ctx.getContext('2d'), { type:'bar', data:{ labels:ranges, datasets:[{ label:'笔记数量', data:counts, backgroundColor:'rgba(6,182,212,0.7)', borderRadius:4 }] }, options:{ ...CONFIG.CHART_DEFAULTS } });
  },
  createEditTimeChart() {
    const ctx = Utils.getElement('editTimeChart'); if (!ctx) return;
    const now = new Date(); const monthMap = {};
    for (let i=5;i>=0;i--) { const d=new Date(now.getFullYear(),now.getMonth()-i,1); const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; monthMap[k]={label:`${d.getMonth()+1}月`,totalRev:0,count:0}; }
    allNotes.forEach(note => { const d=new Date(note.created_at); const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; if (monthMap[k]) { monthMap[k].totalRev+=note.revision_count; monthMap[k].count++; } });
    const labels = Object.values(monthMap).map(m=>m.label), avg = Object.values(monthMap).map(m=>m.count>0?Math.round(m.totalRev/m.count*10)/10:0);
    charts.editTime = new Chart(ctx.getContext('2d'), { type:'line', data:{ labels, datasets:[{ label:'平均修改次数', data:avg, borderColor:CONFIG.CHART_COLORS.emerald, backgroundColor:'rgba(16,185,129,0.1)', fill:true, tension:0.4, pointBackgroundColor:CONFIG.CHART_COLORS.emerald, pointBorderColor:'#fff', pointBorderWidth:2, pointRadius:5 }] }, options:{ ...CONFIG.CHART_DEFAULTS } });
  },
  updateTrendFilter(period) { const d=CONFIG.TIME_FILTER_DATA[period]||CONFIG.TIME_FILTER_DATA.month; if (charts.noteTrend) { charts.noteTrend.data.labels=d.labels; charts.noteTrend.data.datasets[0].data=d.create; charts.noteTrend.data.datasets[1].data=d.edit; charts.noteTrend.update(); } },
  updateCategoryDetail(name) {
    const cn = allNotes.filter(n=>n.category===name), other = allNotes.length-cn.length;
    if (charts.categoryDetailPie) { charts.categoryDetailPie.data.datasets[0].data=[cn.length,other]; charts.categoryDetailPie.data.labels=[name,'其他分类']; charts.categoryDetailPie.update(); }
    const t=Utils.getElement('category-dialog-title'), n=Utils.getElement('category-name'), cnt=Utils.getElement('category-note-count');
    if(t) t.textContent=name+' - 分类详情'; if(n) n.textContent=name;
    if(cnt) cnt.textContent=`该分类下共有 ${cn.length} 篇笔记`;
    const notesList = Utils.getElement('category-notes-list');
    if (notesList) {
      if (cn.length === 0) {
        notesList.innerHTML = '<div class="text-center py-8 text-gray-400 text-sm">该分类下暂无笔记</div>';
      } else {
        const catColor = allCategories.find(c => c.name === name)?.color || '#6366f1';
        const getPreview = (content) => {
          if (!content) return '';
          const stripped = content.replace(/<[^>]*>/g, '').trim();
          return stripped.length > 40 ? stripped.substring(0, 40) + '...' : stripped;
        };
        notesList.innerHTML = cn.sort((a, b) => b.updated_at - a.updated_at).map(note => {
          const preview = getPreview(note.content);
          return `<div class="flex items-start space-x-3 p-3 bg-dark rounded-lg border border-dark-lighter hover:border-indigo-500/50 transition-colors cursor-pointer group" data-note-id="${note.id}">
            <div class="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5" style="background:${catColor}20;color:${catColor}"><i class="fa-solid fa-file-pen text-sm"></i></div>
            <div class="flex-1 min-w-0">
              <h4 class="text-sm font-medium text-white truncate group-hover:text-indigo-400 transition-colors">${DashboardUpdater._escapeHtml(note.title)}</h4>
              <p class="text-xs text-gray-400 mt-0.5 line-clamp-2">${DashboardUpdater._escapeHtml(preview)}</p>
              <p class="text-xs text-gray-500 mt-1">最后更新: ${new Date(note.updated_at).toLocaleDateString('zh-CN')} • 修改${note.revision_count}次</p>
            </div>
            <div class="flex items-center space-x-1 flex-shrink-0 mt-0.5">
              <button class="cat-note-preview-btn p-1.5 text-indigo-400 hover:text-white hover:bg-indigo-500/20 rounded transition-colors" data-note-id="${note.id}" title="预览"><i class="fa-solid fa-eye text-xs"></i></button>
              <button class="cat-note-trash-btn p-1.5 text-red-400 hover:text-white hover:bg-red-500/20 rounded transition-colors" data-note-id="${note.id}" title="删除"><i class="fa-solid fa-trash text-xs"></i></button>
            </div>
          </div>`;
        }).join('');
        notesList.querySelectorAll('.cat-note-preview-btn').forEach(btn => {
          btn.addEventListener('click', function(e) {
            e.stopPropagation();
            _previewNote(this.getAttribute('data-note-id'));
          });
        });
        notesList.querySelectorAll('.cat-note-trash-btn').forEach(btn => {
          btn.addEventListener('click', function(e) {
            e.stopPropagation();
            const nid = this.getAttribute('data-note-id');
            const confirmDialog = Utils.getElement('delete-confirm-dialog');
            const confirmNoteTitle = Utils.getElement('delete-confirm-title');
            const confirmYes = Utils.getElement('delete-confirm-btn');
            const note = allNotes.find(n => n.id === nid);
            if (confirmDialog && confirmNoteTitle && confirmYes) {
              confirmNoteTitle.textContent = note ? note.title : '未知笔记';
              confirmDialog.style.display = 'flex';
              const newBtn = confirmYes.cloneNode(true);
              confirmYes.parentNode.replaceChild(newBtn, confirmYes);
              newBtn.addEventListener('click', async function() {
                try {
                  const res = await apiDeleteNote(API_BASE, userId, nid);
                  if (res.ok) {
                    ToastManager.show('笔记已删除到回收站', 'success');
                    confirmDialog.style.display = 'none';
                    await DataLoader.loadAll();
                    ChartManager.updateCategoryDetail(name);
                  } else {
                    ToastManager.show('删除失败', 'error');
                  }
                } catch (e) {
                  ToastManager.show('删除失败: ' + e.message, 'error');
                }
              });
            }
          });
        });
        notesList.querySelectorAll('[data-note-id]').forEach(row => {
          row.addEventListener('click', function(e) {
            if (e.target.closest('button')) return;
            _previewNote(this.getAttribute('data-note-id'));
          });
        });
      }
    }
  }
};

// ====================== 事件监听 ======================
const EventManager = {
  init() { this.initNavTabs(); this.initNewNoteDropdown(); this.initDialogTriggers(); this.initDialogClosers(); this.initThemeToggle(); this.initLoginForm(); this.initTimeFilters(); this.initSecuritySettings(); this.initNewNoteUI(); this.initEscKey(); this.initProfileAndLogout(); DashboardUpdater.initTotalNotesDialogEvents(); EventLogger.initEventFilters(); EventLogger.initLogManagerOverride(); },
  initProfileAndLogout() {
    const profileLink = Utils.getElement('profile-link');
    if (profileLink) {
      profileLink.addEventListener('click', function(e) {
        e.preventDefault();
        const parent = this.closest('.group');
        if (parent) {
          const dropdown = parent.querySelector('.absolute');
          if (dropdown) dropdown.classList.add('hidden');
        }
        ProfileManager.openDialog();
      });
    }
    const logoutDropdownBtn = Utils.getElement('logout-dropdown-btn');
    if (logoutDropdownBtn) {
      logoutDropdownBtn.addEventListener('click', function(e) {
        e.preventDefault();
        LogoutManager.logout();
      });
    }
    const logoutBtn = Utils.getElement('logout-btn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', function(e) {
        e.preventDefault();
        LogoutManager.logout();
      });
    }
  },
  initNavTabs() {
    Utils.queryAll('.nav-tab').forEach(tab => {
      tab.addEventListener('click', function() {
        Utils.queryAll('.nav-tab').forEach(t => { t.classList.remove('text-indigo-400','border-b-2','border-indigo-400','font-medium'); t.classList.add('text-gray-400','hover:text-white'); });
        this.classList.remove('text-gray-400','hover:text-white'); this.classList.add('text-indigo-400','border-b-2','border-indigo-400','font-medium');
        Utils.queryAll('.page-content').forEach(p => { p.classList.add('hidden'); p.classList.remove('active'); });
        const tabName = this.getAttribute('data-tab');
        const pageId = tabName + '-page', page = Utils.getElement(pageId);
        if (page) { 
          page.classList.remove('hidden'); setTimeout(() => page.classList.add('active'), CONFIG.PAGE_TRANSITION_DELAY); 
        } else {
          // BUG2修复：未找到对应页面时显示"开发中"提示
          const notFoundPage = Utils.getElement(tabName + '-page');
          // 创建临时占位页面
          const container = Utils.getElement('content-container');
          if (container) {
            const placeholder = document.createElement('div');
            placeholder.className = 'page-content active p-5 flex items-center justify-center';
            placeholder.id = pageId;
            placeholder.style.minHeight = '60vh';
            placeholder.innerHTML = `<div class="text-center"><div class="w-24 h-24 rounded-full bg-indigo-500/10 flex items-center justify-center mx-auto mb-6"><i class="fa-solid fa-tools text-indigo-400 text-4xl"></i></div><h2 class="text-2xl font-bold text-white mb-3">功能开发中</h2><p class="text-gray-400 text-lg mb-2">「${DashboardUpdater._escapeHtml(this.textContent.trim())}」页面正在紧锣密鼓地开发中...</p><p class="text-gray-500 text-sm">敬请期待！</p></div>`;
            container.appendChild(placeholder);
            setTimeout(() => placeholder.classList.add('active'), CONFIG.PAGE_TRANSITION_DELAY);
          }
        }
        if (pageId === 'analysis-page') setTimeout(() => { ChartManager.initDashboardCharts(); ChartManager.initAnalysisCharts(); }, CONFIG.CHART_DESTROY_DELAY);
        LogManager.info(`切换到${this.textContent}页面`);
      });
    });
  },
  initNewNoteDropdown() {
    const toggle = Utils.getElement('new-note-toggle'), dropdown = Utils.getElement('new-note-dropdown');
    if (toggle && dropdown) toggle.addEventListener('click', (e) => { e.stopPropagation(); dropdown.classList.toggle('show'); });
    document.addEventListener('click', (e) => { if (dropdown && !e.target.closest('#new-note-container')) dropdown.classList.remove('show'); });
  },
  initDialogTriggers() {
    Utils.queryAll('[data-dialog]').forEach(trigger => {
      trigger.addEventListener('click', function(e) {
        e.preventDefault();
        const dialogId = this.getAttribute('data-dialog') + '-dialog', dialog = Utils.getElement(dialogId);
        if (!dialog) return;
        dialog.style.display = 'flex';
        if (dialogId === 'category-dialog') { const name = Utils.getAttr(this, 'data-category-name') || '分类'; ChartManager.updateCategoryDetail(name); }
        if (dialogId === 'new-note-dialog') { NoteEditor.populateCategories(); NoteEditor.resetEditor(); NoteEditor._initTagDropdown(); CurrentEditorState.restoreToEditor(); CurrentEditorState.startAutoSave(); }
        DashboardUpdater.populateDialog(dialogId);
        LogManager.info(`打开${this.textContent.trim()}对话框`);
      });
    });
  },
  initDialogClosers() {
    Utils.queryAll('.dialog-close').forEach(btn => { btn.addEventListener('click', function() { DialogManager.close(this); }); });
    Utils.queryAll('.dialog-overlay').forEach(overlay => { overlay.addEventListener('click', function(e) { if (e.target === this) DialogManager.close(this); }); });
  },
  initThemeToggle() {
    const t = Utils.getElement('theme-toggle'); if (!t) return;
    t.addEventListener('click', function() {
      const icon = this.querySelector('i'); icon.classList.toggle('fa-sun'); icon.classList.toggle('fa-moon');
      document.body.classList.toggle('dark');
      LogManager.info('切换主题');
    });
  },
  initLoginForm() {
    const f = Utils.getElement('login-form'); if (!f) return;
    f.addEventListener('submit', (e) => { e.preventDefault(); const pwd = Utils.getElement('password'); if (pwd && pwd.value) { LogManager.success('登录成功'); ToastManager.show('登录成功','success'); } else { LogManager.error('请输入密码'); ToastManager.show('请输入密码','error'); } });
  },
  initTimeFilters() {
    Utils.queryAll('.time-filter').forEach(btn => {
      btn.addEventListener('click', function() {
        Utils.queryAll('.time-filter').forEach(b => { b.classList.remove('bg-indigo-600','text-white'); b.classList.add('hover:bg-dark-lighter'); });
        this.classList.remove('hover:bg-dark-lighter'); this.classList.add('bg-indigo-600','text-white');
        ChartManager.updateTrendFilter(Utils.getAttr(this,'data-period')||'month');
        LogManager.info(`切换到${this.textContent}视图`);
      });
    });
  },
  initSecuritySettings() {
    const lockSelect = Utils.getElement('settings-lock-timeout');
    const saveBtn = Utils.getElement('settings-save-security');
    if (lockSelect) {
      // 从 autoLockManager 加载当前值
      const currentTimeout = autoLockManager.getTimeout();
      lockSelect.value = String(currentTimeout);
      
      lockSelect.addEventListener('change', function() {
        // 保存锁定设置到服务器
        const minutes = parseInt(this.value);
        autoLockManager.updateTimeout(minutes);
        LogManager.info(`设置锁定时长: ${minutes} 分钟`);
      });
    }
    if (saveBtn) {
      saveBtn.addEventListener('click', function() {
        if (!lockSelect) return;
        const minutes = parseInt(lockSelect.value);
        autoLockManager.updateTimeout(minutes);
        ToastManager.show(`锁定时间已设置为 ${minutes === 0 ? '永不锁定' : minutes + ' 分钟'}`, 'success');
        LogManager.info(`保存锁定时长设置: ${minutes} 分钟`);
      });
    }
  },
  initNewNoteUI() {
    Utils.queryAll('#editor-toolbar .toolbar-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        const cmd = this.getAttribute('data-cmd'), value = this.getAttribute('data-value')||null;
        const editor = Utils.getElement('new-note-editor'); if (!editor) return;
        editor.focus();
        if (cmd === 'insertImage') { const url = prompt('请输入图片URL:'); if(url) document.execCommand('insertImage',false,url); return; }
        if (cmd === 'createLink') { const url = prompt('请输入链接URL:'); if(url) document.execCommand('createLink',false,url); return; }
        if (cmd === 'heading') { document.execCommand('formatBlock',false,value||'<h2>'); return; }
        document.execCommand(cmd, false, value);
        this.classList.add('bg-indigo-500/30','text-white');
        setTimeout(() => this.classList.remove('bg-indigo-500/30','text-white'), 300);
      });
    });
    const editor = Utils.getElement('new-note-editor');
    if (editor) {
      editor.addEventListener('mouseup', () => this._updateToolbarState());
      editor.addEventListener('keyup', () => this._updateToolbarState());
    }
    const saveBtn = Utils.getElement('new-note-save'), saveDraftBtn = Utils.getElement('new-note-save-draft');
    if (saveBtn) saveBtn.addEventListener('click', () => NoteEditor.saveNote());
    if (saveDraftBtn) saveDraftBtn.addEventListener('click', () => NoteEditor.saveNote('draft'));
    Utils.queryAll('.save-options-close').forEach(btn => { btn.addEventListener('click', () => { const od=Utils.getElement('save-options-dialog'); if(od) od.style.display='none'; }); });
    const sad = Utils.getElement('save-as-draft-btn'); if (sad) sad.addEventListener('click', () => NoteEditor.saveNote('draft'));
    const saf = Utils.getElement('save-as-formal-btn'); if (saf) saf.addEventListener('click', () => NoteEditor.saveNote('formal'));
    const sb = Utils.getElement('new-note-share-btn'); if (sb) sb.addEventListener('click', () => { const sd=Utils.getElement('share-dialog'); if(sd) sd.style.display='flex'; });
    const gs = Utils.getElement('share-generate-btn'); if (gs) gs.addEventListener('click', () => NoteEditor.generateShareLink());
    const cb = Utils.getElement('share-copy-btn');
    if (cb) cb.addEventListener('click', () => { const input=Utils.getElement('share-link-input'); if(input&&input.value) navigator.clipboard.writeText(input.value).then(()=>ToastManager.show('已复制到剪贴板','success')); });
    const db = Utils.getElement('new-note-delete-btn');
    if (db) db.addEventListener('click', () => { if(confirm('确认清空所有内容？')) { NoteEditor.resetEditor(); ToastManager.show('已清空','info'); } });
    const vhBtn = Utils.getElement('version-history-btn');
    if (vhBtn) {
      vhBtn.addEventListener('click', () => {
        const noteId = window._editingNoteId;
        if (!noteId) { ToastManager.show('请先打开一篇笔记再查看版本历史', 'info'); return; }
        showVersionHistory({
          apiBase: API_BASE,
          userId: userId,
          noteId: noteId,
          masterKey: masterKey,
          onRestore: (restored) => {
            const titleEl = Utils.getElement('new-note-title');
            const editorEl = Utils.getElement('new-note-editor');
            if (titleEl) titleEl.value = restored.title || '';
            if (editorEl) editorEl.innerHTML = restored.content || '';
            ToastManager.show('版本已恢复到编辑器，请记得保存', 'success');
          }
        });
      });
    }
    const createCategoryBtn = Utils.getElement('create-category-btn');
    if (createCategoryBtn) createCategoryBtn.addEventListener('click', _saveNewCategory);
    const colorPicker = Utils.getElement('category-color-picker');
    if (colorPicker) {
      let selectedColor = '#3b82f6';
      colorPicker.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', function() {
          colorPicker.querySelectorAll('button').forEach(b => b.classList.remove('ring-2', 'ring-offset-2', 'ring-offset-dark-light'));
          this.classList.add('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
          selectedColor = this.getAttribute('data-color') || '#3b82f6';
          window._selectedCategoryColor = selectedColor;
        });
      });
      const firstColorBtn = colorPicker.querySelector('button');
      if (firstColorBtn) {
        firstColorBtn.classList.add('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
        selectedColor = firstColorBtn.getAttribute('data-color') || '#3b82f6';
      }
      window._selectedCategoryColor = selectedColor;
    }
    const newCategoryFromBtn = Utils.getElement('new-category-from-btn');
    if (newCategoryFromBtn) newCategoryFromBtn.addEventListener('click', function(e) {
      e.preventDefault();
      _openNewCategoryDialog();
      const dropdown = Utils.getElement('new-note-dropdown');
      if (dropdown) dropdown.classList.remove('show');
    });
    const sidebarNewCat = Utils.getElement('sidebar-new-category');
    if (sidebarNewCat) sidebarNewCat.addEventListener('click', function(e) {
      e.preventDefault();
      _openNewCategoryDialog();
    });
    const previewEditBtn = Utils.getElement('preview-edit-btn');
    if (previewEditBtn) {
      previewEditBtn.addEventListener('click', function() {
        const dialog = Utils.getElement('preview-dialog');
        if (dialog) dialog.style.display = 'none';
        const titleEl = Utils.getElement('preview-dialog-title');
        if (titleEl && titleEl._noteId) {
          _editNote(titleEl._noteId);
        }
      });
    }
    const draftsSaveAllBtn = Utils.getElement('drafts-save-all-btn');
    if (draftsSaveAllBtn) {
      draftsSaveAllBtn.addEventListener('click', async function() {
        const drafts = DraftManager.getAll().filter(d => d.status !== 'saved');
        if (drafts.length === 0) { ToastManager.show('没有需要保存的草稿', 'info'); return; }
        if (!confirm(`即将一键保存 ${drafts.length} 篇草稿到云端，是否继续？`)) return;
        // 并行加密和保存所有草稿
        const results = await Promise.allSettled(
          drafts.map(async (draft) => {
            try {
              const tagsData = draft.tags ? JSON.stringify(draft.tags.split(',').map(t => t.trim()).filter(Boolean)) : '';
              const [titleCipher, contentCipher, categoryCipher, tagsCipher] = await Promise.all([
                encrypt(draft.title, masterKey),
                encrypt(draft.content, masterKey),
                encrypt(draft.category, masterKey),
                tagsData ? encrypt(tagsData, masterKey) : Promise.resolve('')
              ]);
              const noteId = draft.noteId || crypto.randomUUID();
              const res = await apiSave(API_BASE, userId, { id: noteId, title_cipher: titleCipher, ciphertext: contentCipher, category_cipher: categoryCipher, tags_cipher: tagsCipher });
              if (res.ok) { DraftManager.remove(draft.id); return 'success'; }
              return 'fail';
            } catch (e) { return 'fail'; }
          })
        );
        const successCount = results.filter(r => r.value === 'success').length;
        const failCount = results.filter(r => r.value === 'fail').length;
        ToastManager.show(`一键保存完成：成功 ${successCount} 篇，失败 ${failCount} 篇`, failCount > 0 ? 'warning' : 'success');
        DraftManager.refreshDisplay();
        await DataLoader.loadAll();
      });
    }
    const draftsClearAllBtn = Utils.getElement('drafts-clear-all-btn');
    if (draftsClearAllBtn) {
      draftsClearAllBtn.addEventListener('click', async function() {
        const drafts = DraftManager.getAll().filter(d => d.status !== 'saved');
        if (drafts.length === 0) { ToastManager.show('没有需要清空的草稿', 'info'); return; }
        if (!confirm(`确认要清空 ${drafts.length} 篇草稿吗？已有笔记的草稿将移入回收站。`)) return;
        let trashCount = 0;
        for (const draft of drafts) {
          if (draft.noteId) {
            try {
              const res = await apiDeleteNote(API_BASE, userId, draft.noteId);
              if (res.ok) trashCount++;
            } catch(e) {}
          }
          DraftManager.remove(draft.id);
        }
        let msg = `已清理 ${drafts.length} 篇草稿`;
        if (trashCount > 0) msg += `，其中 ${trashCount} 篇已移入回收站`;
        ToastManager.show(msg, 'success');
        DraftManager.refreshDisplay();
        if (trashCount > 0) await DataLoader.loadAll();
      });
    }
  },
  _updateToolbarState() {},
  initEscKey() {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        DialogManager.closeAll();
        const od=Utils.getElement('save-options-dialog'); if(od) od.style.display='none';
        const sd=Utils.getElement('share-dialog'); if(sd) sd.style.display='none';
      }
      // Ctrl+L 快捷键：立即锁定系统
      if ((e.ctrlKey || e.metaKey) && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        e.stopPropagation();
        LogManager.info('触发快捷键锁定 (Ctrl+L)');
        autoLockManager._immediateLock();
      }
    });
  }
};

// ====================== 笔记预览 ======================
async function _previewNote(noteId) {
  const note = allNotes.find(n => n.id === noteId);
  if (!note) { ToastManager.show('笔记不存在', 'error'); return; }
  const dialog = Utils.getElement('preview-dialog');
  const titleEl = Utils.getElement('preview-dialog-title');
  const content = Utils.getElement('preview-content');
  if (!dialog || !titleEl || !content) return;
  titleEl.textContent = note.title;
  titleEl._noteId = noteId;
  // 按需加载内容（如果尚未解密）
  const noteContent = note.content || await DataLoader.loadNoteContent(noteId);
  content.innerHTML = `<div class="mb-3 flex items-center gap-2 flex-wrap">
    <span class="text-xs text-gray-400 bg-dark-lighter px-2 py-0.5 rounded">${NoteEditor._escapeHtml(note.category)}</span>
    <span class="text-xs text-gray-500">修改${note.revision_count}次</span>
    <span class="text-xs text-gray-500">${new Date(note.updated_at).toLocaleString('zh-CN', {hour12: false})}</span>
  </div>
  <div class="prose prose-invert max-w-none">${noteContent || '<span class="text-gray-400">内容为空</span>'}</div>`;
  dialog.style.zIndex = '10001';
  dialog.style.display = 'flex';
}

// ====================== 笔记编辑 ======================
function _editNote(noteId) {
  const note = allNotes.find(n => n.id === noteId);
  if (!note) { ToastManager.show('笔记不存在', 'error'); return; }
  DialogManager.closeAll();
  window._editingNoteId = noteId;
  const localState = CurrentEditorState.get();
  const hasLocalDraft = localState && localState.editingNoteId === noteId;
  if (hasLocalDraft) {
    showRestoreDialog({
      localDraft: { title: localState.title, content: localState.content, savedAt: localState.savedAt },
      serverNote: { title: note.title, content: note.content, updatedAt: note.updated_at },
      onPushToServer: async () => {
        const titleEl = Utils.getElement('new-note-title');
        const editorEl = Utils.getElement('new-note-editor');
        const catSelectEl = Utils.getElement('new-note-category');
        const tagsInputEl = Utils.getElement('new-note-tags');
        if (titleEl) titleEl.value = localState.title || '';
        if (editorEl) editorEl.innerHTML = localState.content || '';
        if (catSelectEl) { NoteEditor.populateCategories(); catSelectEl.value = localState.category || '未分类'; }
        if (tagsInputEl) tagsInputEl.value = localState.tags || '';
        window._editingNoteId = noteId;
        CurrentEditorState.clear();
        await NoteEditor.saveNote('formal');
        // 推送后打开编辑器
        NoteEditor._initTagDropdown();
        const nd = Utils.getElement('new-note-dialog');
        if (nd) { nd.style.display = 'flex'; nd.style.zIndex = '9999'; }
        CurrentEditorState.startAutoSave();
        ToastManager.show('已将本地草稿推送到服务端，可继续编辑', 'success');
      },
      onRestore: () => {
        const titleEl = Utils.getElement('new-note-title');
        const editorEl = Utils.getElement('new-note-editor');
        const catSelectEl = Utils.getElement('new-note-category');
        const tagsInputEl = Utils.getElement('new-note-tags');
        if (titleEl) titleEl.value = localState.title || '';
        if (editorEl) editorEl.innerHTML = localState.content || '';
        if (catSelectEl) { NoteEditor.populateCategories(); catSelectEl.value = localState.category || '未分类'; }
        if (tagsInputEl) tagsInputEl.value = localState.tags || '';
        NoteEditor._initTagDropdown();
        const nd = Utils.getElement('new-note-dialog');
        if (nd) { nd.style.display = 'flex'; nd.style.zIndex = '9999'; }
        CurrentEditorState.startAutoSave();
        ToastManager.show('已恢复本地草稿', 'info');
      },
      onDiscard: () => {
        _openEditorWithNote(note);
      },
      onShowHistory: () => {
        _openEditorWithNote(note);
        showVersionHistory({
          apiBase: API_BASE,
          userId: userId,
          noteId: noteId,
          masterKey: masterKey,
          onRestore: (restored) => {
            const titleEl = Utils.getElement('new-note-title');
            const editorEl = Utils.getElement('new-note-editor');
            const catSelectEl = Utils.getElement('new-note-category');
            const tagsInputEl = Utils.getElement('new-note-tags');
            if (titleEl) titleEl.value = restored.title || '';
            if (editorEl) editorEl.innerHTML = restored.content || '';
            if (catSelectEl) {
              NoteEditor.populateCategories();
              catSelectEl.value = restored.category || '';
            }
            if (tagsInputEl) {
              // tags 可能是 JSON 字符串，尝试解析为逗号分隔的字符串
              let tagsValue = restored.tags || '';
              try {
                const parsed = JSON.parse(tagsValue);
                if (Array.isArray(parsed)) tagsValue = parsed.join(', ');
              } catch (e) {}
              tagsInputEl.value = tagsValue;
            }
            ToastManager.show('版本已恢复到编辑器，请记得保存', 'success');
          }
        });
      }
    });
  } else {
    _openEditorWithNote(note);
  }
}

async function _openEditorWithNote(note) {
  const title = Utils.getElement('new-note-title');
  const editor = Utils.getElement('new-note-editor');
  const catSelect = Utils.getElement('new-note-category');
  const tagsInput = Utils.getElement('new-note-tags');
  // 按需加载内容（如果尚未解密）
  const noteContent = note.content || await DataLoader.loadNoteContent(note.id);
  if (title) title.value = note.title;
  if (editor) editor.innerHTML = noteContent || '';
  if (catSelect) {
    NoteEditor.populateCategories();
    catSelect.value = note.categoryId || note.category || '';
  }
  if (tagsInput) tagsInput.value = (note.tags && Array.isArray(note.tags)) ? note.tags.join(', ') : '';
  NoteEditor._initTagDropdown();
  CurrentEditorState.clear();
  const nd = Utils.getElement('new-note-dialog');
  if (nd) {
    nd.style.display = 'flex';
    nd.style.zIndex = '9999';
  }
  CurrentEditorState.startAutoSave();
  ToastManager.show('正在编辑笔记: ' + note.title, 'info');
}

// ====================== 分类相关操作 ======================
function _showCategoryNotes(catName) {
  const dialog = Utils.getElement('category-dialog');
  if (dialog) {
    ChartManager.updateCategoryDetail(catName);
    dialog.style.display = 'flex';
    dialog.style.zIndex = '9999';
  }
}

async function _editCategory(catId, newName, newColor) {
  try {
    const oldCat = allCategories.find(c => c.id === catId);
    const oldName = oldCat ? oldCat.name : '';
    if (oldName.toLowerCase() !== newName.toLowerCase()) {
      const duplicate = allCategories.find(c => c.id !== catId && c.name.toLowerCase() === newName.toLowerCase());
      if (duplicate) {
        const errMsg = `编辑分类失败：分类「${newName}」已存在，请使用其他名称`;
        ToastManager.show(errMsg, 'error');
        LogManager.warning(errMsg);
        return;
      }
    }
    const nameCipher = await encrypt(newName, masterKey);
    const res = await apiSaveCategory(API_BASE, userId, { id: catId, name_cipher: nameCipher, color: newColor || '#6366f1' });
    if (res.ok) {
      if (oldName && oldName !== newName) {
        const notesToUpdate = allNotes.filter(n => n.category === oldName);
        for (const note of notesToUpdate) {
          try {
            const contentCipher = await encrypt(note.content || '', masterKey);
            const categoryCipher = await encrypt(newName, masterKey);
            const titleCipher = await encrypt(note.title, masterKey);
            const tagsData = note.tags && note.tags.length > 0 ? JSON.stringify(note.tags) : '';
            const tagsCipher = tagsData ? await encrypt(tagsData, masterKey) : '';
            await apiSave(API_BASE, userId, {
              id: note.id,
              title_cipher: titleCipher,
              ciphertext: contentCipher,
              category_cipher: categoryCipher,
              tags_cipher: tagsCipher
            });
            // 更新本地笔记数据中的分类名称
            note.category = newName;
          } catch (e) {
            console.error('更新笔记分类失败:', note.id, e);
          }
        }
        if (notesToUpdate.length > 0) {
          ToastManager.show(`已同步更新 ${notesToUpdate.length} 篇笔记的分类`, 'info');
        }
      }
      // BUG1修复：直接更新本地 allCategories 数组中的颜色和名称，确保立即生效
      if (oldCat) {
        oldCat.color = newColor || '#6366f1';
        if (oldName !== newName) oldCat.name = newName;
      }
      ToastManager.show('分类已更新', 'success');
      LogManager.success(`更新分类: ${newName}`);
      // 立即重新渲染侧边栏，确保颜色变更可见
      SidebarManager.renderCategories();
      DashboardUpdater.updateCategoryPieChart();
      DashboardUpdater.updateRecentUpdates();
      // 后台异步重新加载完整数据（不阻塞UI）
      DataLoader.loadAll().then(() => {
        SidebarManager.renderCategories();
        ChartManager.initDashboardCharts();
        if (Utils.getElement('total-categories-dialog')?.style.display === 'flex') {
          DashboardUpdater._populateCategoriesDialog();
        }
      }).catch(() => {});
    } else {
      const err = await res.json();
      ToastManager.show('更新分类失败: ' + (err.err || '未知错误'), 'error');
    }
  } catch (e) {
    ToastManager.show('更新分类失败: ' + e.message, 'error');
  }
}

async function _deleteCategory(catId) {
  try {
    const res = await apiRemoveCategory(API_BASE, userId, catId);
    if (res.ok) {
      ToastManager.show('分类已删除', 'success');
      LogManager.success('删除分类成功');
      await DataLoader.loadAll();
      SidebarManager.renderCategories();
      DashboardUpdater.updateCategoryPieChart();
      DashboardUpdater.updateRecentUpdates();
      ChartManager.initDashboardCharts();
    } else {
      const err = await res.json();
      ToastManager.show('删除分类失败: ' + (err.err || '未知错误'), 'error');
    }
  } catch (e) {
    ToastManager.show('删除分类失败: ' + e.message, 'error');
  }
}

function _openNewCategoryDialog() {
  const dialog = Utils.getElement('new-category-dialog');
  if (!dialog) return;
  const nameInput = Utils.getElement('new-category-name');
  if (nameInput) nameInput.value = '';
  const colorList = ['#3b82f6','#a855f7','#ec4899','#f97316','#10b981','#8b5cf6','#f59e0b','#06b6d4','#ef4444','#14b8a6'];
  const nextColor = colorList[allCategories.length % colorList.length];
  const colorPicker = Utils.getElement('category-color-picker');
  if (colorPicker) {
    colorPicker.querySelectorAll('button').forEach((b) => {
      b.classList.remove('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
      const btnColor = b.getAttribute('data-color');
      if (btnColor === nextColor) {
        b.classList.add('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
      }
    });
    window._selectedCategoryColor = nextColor;
  }
  const errEl = Utils.getElement('new-category-error');
  if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
  dialog.style.display = 'flex';
  dialog.style.zIndex = '9999';
}

async function _saveNewCategory() {
  const nameInput = Utils.getElement('new-category-name');
  if (!nameInput) return;
  const name = nameInput.value.trim();
  if (!name) { 
    const errEl = Utils.getElement('new-category-error');
    if (errEl) { errEl.textContent = '请输入分类名称'; errEl.classList.remove('hidden'); }
    ToastManager.show('请输入分类名称', 'error'); 
    return; 
  }
  const duplicate = allCategories.find(c => c.name.toLowerCase() === name.toLowerCase());
  if (duplicate) {
    const errMsg = `创建分类失败：分类「${name}」已存在，请使用其他名称`;
    const errEl = Utils.getElement('new-category-error');
    if (errEl) { errEl.textContent = errMsg; errEl.classList.remove('hidden'); }
    ToastManager.show(errMsg, 'error');
    LogManager.warning(errMsg);
    return;
  }
  try {
    const nameCipher = await encrypt(name, masterKey);
    const res = await apiSaveCategory(API_BASE, userId, { 
      id: crypto.randomUUID(), 
      name_cipher: nameCipher,
      color: window._selectedCategoryColor || '#3b82f6'
    });
    if (res.ok) {
      ToastManager.show('分类已创建', 'success');
      LogManager.success(`创建分类: ${name}`);
      const dialog = Utils.getElement('new-category-dialog');
      if (dialog) dialog.style.display = 'none';
      await DataLoader.loadAll();
      SidebarManager.renderCategories();
      NoteEditor.populateCategories();
      DashboardUpdater.updateCategoryPieChart();
      DashboardUpdater.updateRecentUpdates();
      ChartManager.initDashboardCharts();
    } else {
      const err = await res.json();
      ToastManager.show('创建分类失败: ' + (err.err || '未知错误'), 'error');
    }
  } catch (e) {
    ToastManager.show('创建分类失败: ' + e.message, 'error');
  }
}

function _openEditCategoryDialog(catId, currentName) {
  const dialog = Utils.getElement('edit-category-dialog');
  if (!dialog) return;
  const nameInput = Utils.getElement('edit-category-name');
  if (nameInput) nameInput.value = currentName;
  const cat = allCategories.find(c => c.id === catId);
  const currentColor = cat ? cat.color : '#3b82f6';
  const colorPicker = Utils.getElement('edit-category-color-picker');
  if (colorPicker) {
    colorPicker.querySelectorAll('button').forEach(btn => {
      btn.classList.remove('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
      const color = btn.getAttribute('data-color');
      if (color === currentColor) {
        btn.classList.add('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
        window._editCategoryColor = color;
      }
    });
  }
  window._editCategoryId = catId;
  const errEl = Utils.getElement('edit-category-error');
  if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
  dialog.style.display = 'flex';
  dialog.style.zIndex = '9999';
}

(function initEditCategoryDialogEvents() {
  const editColorPicker = Utils.getElement('edit-category-color-picker');
  if (editColorPicker) {
    editColorPicker.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', function() {
        editColorPicker.querySelectorAll('button').forEach(b => b.classList.remove('ring-2', 'ring-offset-2', 'ring-offset-dark-light'));
        this.classList.add('ring-2', 'ring-offset-2', 'ring-offset-dark-light');
        window._editCategoryColor = this.getAttribute('data-color') || '#3b82f6';
      });
    });
  }
  const editSaveBtn = Utils.getElement('edit-category-save-btn');
  if (editSaveBtn) {
    editSaveBtn.addEventListener('click', async function() {
      const nameInput = Utils.getElement('edit-category-name');
      if (!nameInput) return;
      const name = nameInput.value.trim();
      if (!name) {
        const errEl = Utils.getElement('edit-category-error');
        if (errEl) { errEl.textContent = '请输入分类名称'; errEl.classList.remove('hidden'); }
        ToastManager.show('请输入分类名称', 'error');
        return;
      }
      const catId = window._editCategoryId;
      const color = window._editCategoryColor || '#3b82f6';
      await _editCategory(catId, name, color);
      const dialog = Utils.getElement('edit-category-dialog');
      if (dialog) dialog.style.display = 'none';
    });
  }
})();

// ====================== 标签编辑 ======================
function _openEditTagDialog(tagName) {
  const dialog = Utils.getElement('edit-tag-dialog');
  if (!dialog) return;
  const oldNameInput = Utils.getElement('edit-tag-old-name');
  const newNameInput = Utils.getElement('edit-tag-new-name');
  if (oldNameInput) oldNameInput.value = tagName;
  if (newNameInput) {
    newNameInput.value = tagName;
    newNameInput.focus();
    newNameInput.select();
  }
  window._editTagOldName = tagName;
  const errEl = Utils.getElement('edit-tag-error');
  if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
  DialogManager.closeAll();
  dialog.style.display = 'flex';
  dialog.style.zIndex = '9999';
}

(function initEditTagDialogEvents() {
  const editTagSaveBtn = Utils.getElement('edit-tag-save-btn');
  if (editTagSaveBtn) {
    editTagSaveBtn.addEventListener('click', async function() {
      const oldNameInput = Utils.getElement('edit-tag-old-name');
      const newNameInput = Utils.getElement('edit-tag-new-name');
      const errEl = Utils.getElement('edit-tag-error');
      if (!oldNameInput || !newNameInput) return;
      const oldName = oldNameInput.value.trim();
      const newName = newNameInput.value.trim();
      if (!newName) {
        if (errEl) { errEl.textContent = '请输入新标签名称'; errEl.classList.remove('hidden'); }
        ToastManager.show('请输入新标签名称', 'error');
        return;
      }
      if (oldName === newName) {
        ToastManager.show('标签名称未变更', 'info');
        const dialog = Utils.getElement('edit-tag-dialog');
        if (dialog) dialog.style.display = 'none';
        return;
      }
      const taggedNotes = allNotes.filter(n => n.tags && n.tags.includes(oldName));
      if (taggedNotes.length === 0) {
        ToastManager.show('未找到包含此标签的笔记', 'info');
        const dialog = Utils.getElement('edit-tag-dialog');
        if (dialog) dialog.style.display = 'none';
        return;
      }
      try {
        let successCount = 0;
        for (const note of taggedNotes) {
          const newTags = note.tags.map(t => t === oldName ? newName : t);
          const tagsData = newTags.length > 0 ? JSON.stringify(newTags) : '';
          const tagsCipher = tagsData ? await encrypt(tagsData, masterKey) : '';
          const contentCipher = await encrypt(note.content || '', masterKey);
          const categoryCipher = await encrypt(note.category || '未分类', masterKey);
          const titleCipher = await encrypt(note.title, masterKey);
          const res = await apiSave(API_BASE, userId, { 
            id: note.id, 
            title_cipher: titleCipher, 
            ciphertext: contentCipher,
            category_cipher: categoryCipher,
            tags_cipher: tagsCipher
          });
          if (res.ok) successCount++;
        }
        if (successCount > 0) {
          ToastManager.show(`已更新标签「${oldName}」为「${newName}」(更新${successCount}篇笔记)`, 'success');
          const dialog = Utils.getElement('edit-tag-dialog');
          if (dialog) dialog.style.display = 'none';
          await DataLoader.loadAll();
          DashboardUpdater.refreshAll();
          DashboardUpdater._populateTagsDialog();
        } else {
          ToastManager.show('更新标签失败', 'error');
        }
      } catch (e) {
        ToastManager.show('更新标签失败: ' + e.message, 'error');
      }
    });
  }
})();

// ====================== 初始化 ======================
document.addEventListener('DOMContentLoaded', async () => {
  TimeManager.init();
  CountAnimation.init();
  ChartManager.initDashboardCharts();
  EventManager.init();
  LogManager.info('页面加载完成');
  await DataLoader.loadAll();

  // 初始化自动锁定（在数据加载完成后）
  if (masterKey) {
    const savedMasterKey = masterKey;
    autoLockManager.onLock = () => {
      LogManager.info('系统已锁定');
    };
    autoLockManager.onUnlock = async (inputKey) => {
      const originalKeyHash = await getKeyHash(savedMasterKey);
      const inputKeyHash = await getKeyHash(inputKey);
      if (inputKeyHash === originalKeyHash) {
        masterKey = savedMasterKey;
        LogManager.info('系统解锁成功');
        return true;
      }
      return false;
    };
    autoLockManager.init();
  }

  // 跨标签页数据同步：监听 localStorage 变化（经典版在其他标签页保存时自动刷新）
  window.addEventListener('storage', (e) => {
    // 当其他标签页修改了草稿、笔记数据或 authToken 时，重新加载数据
    if (e.key === 'encrypted_notes_drafts' || 
        e.key && e.key.startsWith('draft_') ||
        e.key === 'encrypted_notes_current_editor') {
      LogManager.info('检测到其他标签页的数据变更，正在同步...');
      DataLoader.loadAll().catch(() => {});
    }
  });

  console.log(`%c🔐 加密笔记 - 主应用`, `color: #6366f1; font-size: 16px; font-weight: bold;`);
  console.log(`%c版本: v6.2.0 (优化版)`, 'color: #8b5cf6;');
});

// ====================== 全局错误边界 ======================
// 防止单个操作异常导致整个应用白屏
window.addEventListener('error', (event) => {
  console.error('全局未捕获错误:', event.message, event.filename, event.lineno);
  // 确保 loading 遮罩关闭
  LoadingOverlay.hide();
  // 确保 Toast 可见
  try { ToastManager.show('发生未知错误，请刷新页面重试', 'error'); } catch (_) {}
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('未处理的 Promise 拒绝:', event.reason);
  LoadingOverlay.hide();
  // 不阻塞 UI，静默记录
  try { LogManager.error('异步操作失败: ' + (event.reason?.message || event.reason || '未知')); } catch (_) {}
});
