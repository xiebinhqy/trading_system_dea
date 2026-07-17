/**
 * 网页收藏 - 书签导航应用
 * 完全复刻自 https://nav.iowen.cn/bookmark
 * 纯前端版本，使用 localStorage 存储数据
 */
(function ($) {
    'use strict';

    // ===== 配置常量 =====
    const CONFIG = {
        WALLPAPER_BASE: 'https://nav.iowen.cn/wp-content/uploads/wallpapers/images/',
        WALLPAPER_COUNT: 30,
        STORAGE_KEY: 'bm_data',
        DEFAULT_SEARCH: 'baidu',
        SEARCH_ENGINES: {
            baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=', icon: 'assets/search-icons/baidu.svg' },
            google: { name: 'Google', url: 'https://www.google.com/search?q=', icon: 'assets/search-icons/google.svg' },
            bing: { name: 'Bing', url: 'https://www.bing.com/search?q=', icon: 'assets/search-icons/bing.svg' },
            sogou: { name: '搜狗', url: 'https://www.sogou.com/web?query=', icon: 'assets/search-icons/sogou.svg' },
            '360': { name: '360', url: 'https://www.so.com/s?q=', icon: 'assets/search-icons/360.svg' },
            duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=', icon: 'assets/search-icons/duckduckgo.svg' }
        },
        CATEGORIES: [
            { id: 'hot', name: '热门', type: 'bm' },
            { id: 1, name: '默认', type: 'bm' },
            { id: 740, name: '影音视听', type: 'favorites' },
            { id: 648, name: '站长工具', type: 'favorites' },
            { id: 497, name: '网盘云储', type: 'favorites' },
            { id: 41, name: '用户演示', type: 'favorites' },
            { id: 25, name: 'UED团队', type: 'favorites' },
            { id: 24, name: 'Chrome插件', type: 'favorites' },
            { id: 23, name: '在线工具', type: 'favorites' },
            { id: 22, name: '在线配色', type: 'favorites' },
            { id: 21, name: '交互动效', type: 'favorites' },
            { id: 20, name: '界面设计', type: 'favorites' },
            { id: 19, name: '图形创意', type: 'favorites' },
            { id: 18, name: '常用工具', type: 'favorites' },
            { id: 17, name: 'PPT资源', type: 'favorites' },
            { id: 16, name: '摄影图库', type: 'favorites' },
            { id: 15, name: 'Mockup', type: 'favorites' },
            { id: 14, name: '字体资源', type: 'favorites' },
            { id: 13, name: 'Sketch资源', type: 'favorites' },
            { id: 12, name: 'UI资源', type: 'favorites' },
            { id: 11, name: '平面素材', type: 'favorites' },
            { id: 10, name: 'LOGO设计', type: 'favorites' },
            { id: 9, name: '图标素材', type: 'favorites' },
            { id: 8, name: '素材资源', type: 'favorites' },
            { id: 7, name: '网页灵感', type: 'favorites' },
            { id: 6, name: '界面灵感', type: 'favorites' },
            { id: 5, name: '发现产品', type: 'favorites' },
            { id: 4, name: '灵感采集', type: 'favorites' },
            { id: 3, name: '社区资讯', type: 'favorites' },
            { id: 2, name: '常用推荐', type: 'favorites' }
        ],
        DEFAULT_ICONS: [
            { id: 'bm_1', name: '百度', url: 'https://www.baidu.com', icon: 'https://www.baidu.com/favicon.ico', category: 'hot' },
            { id: 'bm_2', name: 'Google', url: 'https://www.google.com', icon: 'https://www.google.com/favicon.ico', category: 'hot' },
            { id: 'bm_3', name: 'B站', url: 'https://www.bilibili.com', icon: 'https://www.bilibili.com/favicon.ico', category: 'hot' },
            { id: 'bm_4', name: 'GitHub', url: 'https://github.com', icon: 'https://github.com/favicon.ico', category: 'hot' },
            { id: 'bm_5', name: '知乎', url: 'https://www.zhihu.com', icon: 'https://www.zhihu.com/favicon.ico', category: 'hot' },
            { id: 'bm_6', name: '微博', url: 'https://weibo.com', icon: 'https://weibo.com/favicon.ico', category: 'hot' },
            { id: 'bm_7', name: 'CSDN', url: 'https://www.csdn.net', icon: 'https://www.csdn.net/favicon.ico', category: 'hot' },
            { id: 'bm_8', name: '淘宝', url: 'https://www.taobao.com', icon: 'https://www.taobao.com/favicon.ico', category: 'hot' }
        ]
    };

    // ===== 数据管理 =====
    const DataStore = {
        _data: null,

        init() {
            const stored = localStorage.getItem(CONFIG.STORAGE_KEY);
            if (stored) {
                try { this._data = JSON.parse(stored); } catch (e) { this._data = null; }
            }
            if (!this._data) {
                this._data = this._getDefaults();
            }
            return this._data;
        },

        _getDefaults() {
            return {
                icons: CONFIG.DEFAULT_ICONS.map(icon => ({ ...icon })),
                categories: CONFIG.CATEGORIES.map(c => ({ ...c })),
                settings: {
                    wallpaper: '',
                    blur: 0,
                    brightness: 0,
                    searchEngine: 'baidu',
                    iconSize: 60,
                    iconRadius: 18,
                    iconGapRow: 34,
                    iconGapCol: 30,
                    themeColor: '#f1404b',
                    timeColor: '#ffffff',
                    iconTextColor: '#ffffff'
                },
                customIcons: [],
                gadgets: [],
                slides: []
            };
        },

        save() {
            localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(this._data));
        },

        get() { return this._data; },

        getIcons() { return this._data.icons || []; },

        getCategories() { return this._data.categories || CONFIG.CATEGORIES; },

        getCustomIcons() { return this._data.customIcons || []; },

        getSettings() { return this._data.settings; },

        addIcon(icon) {
            icon.id = 'icon_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
            this._data.icons.push(icon);
            this.save();
            return icon;
        },

        removeIcon(id) {
            this._data.icons = this._data.icons.filter(i => i.id !== id);
            this.save();
        },

        updateIcon(id, data) {
            const idx = this._data.icons.findIndex(i => i.id === id);
            if (idx > -1) {
                Object.assign(this._data.icons[idx], data);
                this.save();
            }
        },

        updateSettings(settings) {
            Object.assign(this._data.settings, settings);
            this.save();
        },

        reorderIcons(icons) {
            this._data.icons = icons;
            this.save();
        }
    };

    // ===== 工具函数 =====
    const Utils = {
        padZero(n) { return n < 10 ? '0' + n : '' + n; },

        getWallpaperUrl(index) {
            index = index || Math.floor(Math.random() * CONFIG.WALLPAPER_COUNT) + 1;
            return CONFIG.WALLPAPER_BASE + String(index).padStart(3, '0') + '.jpg';
        },

        getFaviconUrl(url) {
            try {
                const u = new URL(url);
                return u.origin + '/favicon.ico';
            } catch (e) {
                return '';
            }
        },

        debounce(fn, delay) {
            let timer;
            return function (...args) {
                clearTimeout(timer);
                timer = setTimeout(() => fn.apply(this, args), delay);
            };
        },

        getIconText(name) {
            if (!name) return '?';
            const match = name.match(/[\u4e00-\u9fa5a-zA-Z0-9]/);
            return match ? match[0].toUpperCase() : name.charAt(0).toUpperCase();
        }
    };

    // ===== 时钟 =====
    const Clock = {
        init() {
            this.update();
            setInterval(() => this.update(), 1000);
        },

        update() {
            const now = new Date();
            $('.bm-time-text .hh').text(Utils.padZero(now.getHours()));
            $('.bm-time-text .mm').text(Utils.padZero(now.getMinutes()));
            $('.bm-time-text .ss').text(Utils.padZero(now.getSeconds()));
        }
    };

    // ===== 壁纸 =====
    const Wallpaper = {
        init() {
            const settings = DataStore.getSettings();
            const imgUrl = settings.wallpaper || Utils.getWallpaperUrl();
            $('.wallpaper-img').attr('src', imgUrl);
            this.applyBlur(settings.blur);
            this.applyBrightness(settings.brightness);
        },

        applyBlur(val) {
            document.documentElement.style.setProperty('--wallpaper-blur', val + 'px');
        },

        applyBrightness(val) {
            document.documentElement.style.setProperty('--wallpaper-brightness', val / 100);
        }
    };

    // ===== 搜索 =====
    const Search = {
        currentEngine: 'baidu',
        smartTipsData: [],

        init() {
            const settings = DataStore.getSettings();
            this.currentEngine = settings.searchEngine || CONFIG.DEFAULT_SEARCH;
            this.renderEngineIcon();
            this.renderEngineDropdown();
            this.bindEvents();
        },

        renderEngineIcon() {
            const engine = CONFIG.SEARCH_ENGINES[this.currentEngine];
            if (engine) {
                $('.search-type-img').attr('src', engine.icon);
                $('input[name="search_type"]').val(this.currentEngine);
            }
        },

        renderEngineDropdown() {
            const $dropdown = $('.search-type-dropdown');
            $dropdown.empty();
            Object.keys(CONFIG.SEARCH_ENGINES).forEach(key => {
                const engine = CONFIG.SEARCH_ENGINES[key];
                const $item = $('<div class="search-type-item-btn" data-engine="' + key + '">' +
                    '<img src="' + engine.icon + '" alt="' + engine.name + '" title="' + engine.name + '">' +
                    '</div>');
                $dropdown.append($item);
            });
        },

        bindEvents() {
            const $searchInput = $('#search-text');
            const $searchTypeBox = $('.search-type-box');
            const $searchTypeDropdown = $('.search-type-dropdown');
            const $searchClear = $('.search-clear');
            const $smartTips = $('.search-smart-tips');

            // 点击切换搜索引擎按钮
            $searchTypeBox.on('click', (e) => {
                e.stopPropagation();
                $searchTypeDropdown.toggleClass('active');
            });

            // 选择搜索引擎
            $searchTypeDropdown.on('click', '.search-type-item-btn', (e) => {
                const engine = $(e.currentTarget).data('engine');
                this.currentEngine = engine;
                this.renderEngineIcon();
                $searchTypeDropdown.removeClass('active');
                DataStore.updateSettings({ searchEngine: engine });
            });

            // 点击其他地方关闭下拉
            $(document).on('click', () => {
                $searchTypeDropdown.removeClass('active');
                $smartTips.hide();
            });

            // 搜索输入
            $searchInput.on('input', () => {
                const val = $searchInput.val().trim();
                if (val) {
                    $searchClear.show();
                    this.showSmartTips(val);
                } else {
                    $searchClear.hide();
                    $smartTips.hide();
                }
            });

            // 清除搜索
            $searchClear.on('click', () => {
                $searchInput.val('').focus();
                $searchClear.hide();
                $smartTips.hide();
            });

            // 回车搜索
            $searchInput.on('keydown', (e) => {
                if (e.key === 'Enter') {
                    const val = $searchInput.val().trim();
                    if (val) {
                        this.doSearch(val);
                    }
                }
                // 上下箭头导航智能提示
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    this.navigateSmartTips(e.key === 'ArrowDown' ? 'down' : 'up');
                }
            });

            // 智能提示点击
            $smartTips.on('click', 'li', (e) => {
                const text = $(e.currentTarget).data('text') || $(e.currentTarget).text();
                $searchInput.val(text);
                $smartTips.hide();
                this.doSearch(text);
            });
        },

        doSearch(query) {
            const engine = CONFIG.SEARCH_ENGINES[this.currentEngine];
            if (engine) {
                window.open(engine.url + encodeURIComponent(query), '_blank');
            }
        },

        showSmartTips(query) {
            // 模拟智能提示 - 用热门搜索
            const tips = CONFIG.DEFAULT_ICONS.map(i => i.name).filter(n => n.includes(query));
            const $tips = $('.search-smart-tips');
            const $ul = $tips.find('ul');
            $ul.empty();
            if (tips.length > 0) {
                tips.slice(0, 8).forEach(t => {
                    $ul.append('<li data-text="' + t + '">' + t + '</li>');
                });
                $tips.show();
            } else {
                $tips.hide();
            }
        },

        navigateSmartTips(dir) {
            const $items = $('.search-smart-tips li');
            if (!$items.length) return;
            let currentIdx = $items.index($('.search-smart-tips li.current'));
            $items.removeClass('current');
            if (dir === 'down') {
                currentIdx = (currentIdx + 1) % $items.length;
            } else {
                currentIdx = (currentIdx - 1 + $items.length) % $items.length;
            }
            $items.eq(currentIdx).addClass('current');
        }
    };

    // ===== 图标网格 =====
    const IconGrid = {
        currentCategory: 'hot',

        init() {
            this.render();
            this.bindEvents();
        },

        render() {
            const $container = $('#links_slides');
            $container.empty();
            const icons = DataStore.getIcons();
            const categories = DataStore.getCategories();

            // 按分类分组
            categories.forEach(cat => {
                const catIcons = icons.filter(i => i.category === cat.id);
                if (catIcons.length === 0) return;
                const $page = $('<div class="page-group" data-category="' + cat.id + '">');
                const $grid = $('<div class="d-grid grid-cols-xl-10 grid-cols-lg-8 grid-cols-md-6 grid-cols-sm-4 grid-cols-3">');
                catIcons.forEach(icon => {
                    const $item = this.createIconItem(icon);
                    $grid.append($item);
                });
                $page.append($grid);
                $container.append($page);

                // 初始化 Sortable
                if (typeof Sortable !== 'undefined') {
                    Sortable.create($grid[0], {
                        animation: 150,
                        ghostClass: 'sortable-ghost',
                        dragClass: 'sortable-drag',
                        onEnd: (evt) => {
                            // 更新排序
                            const items = [];
                            $grid.find('.links-item').each(function () {
                                const id = $(this).data('id');
                                const icon = DataStore.getIcons().find(i => i.id === id);
                                if (icon) items.push(icon);
                            });
                            // 合并其他分类的图标
                            const otherIcons = DataStore.getIcons().filter(i => i.category !== cat.id);
                            DataStore.reorderIcons([...otherIcons, ...items]);
                        }
                    });
                }
            });

            // 如果没有图标，显示空状态提示
            if (icons.length === 0) {
                $container.html('<div class="text-center py-5" style="color:#fff;font-size:18px;text-shadow:0 2px 10px rgba(0,0,0,0.5);"><i class="iconfont icon-widgets" style="font-size:48px;display:block;margin-bottom:20px;"></i>点击右下角 + 添加书签</div>');
            }
        },

        createIconItem(icon) {
            const $item = $('<div class="links-item i1x1" data-id="' + icon.id + '" data-type="icon">');
            const $body = $('<a class="i-body" href="' + icon.url + '" target="_blank" title="' + icon.name + '">');

            if (icon.icon) {
                $body.append('<img class="i-img" src="' + icon.icon + '" alt="' + icon.name + '" loading="lazy" onerror="this.style.display=\'none\';this.nextSibling.style.display=\'flex\'">' +
                    '<div class="i-font-icon" style="display:none;">' + Utils.getIconText(icon.name) + '</div>');
            } else {
                $body.append('<div class="i-font-icon" style="background:' + (icon.color || '#666') + ';">' + Utils.getIconText(icon.name) + '</div>');
            }

            $item.append($body);
            $item.append('<span class="i-title line1">' + icon.name + '</span>');

            // 右键菜单
            $item.on('contextmenu', (e) => {
                e.preventDefault();
                this.showContextMenu(e, icon);
            });

            return $item;
        },

        showContextMenu(e, icon) {
            const $menu = $('#context-menu');
            $menu.html('' +
                '<div class="bm-menu-item edit-icon" data-id="' + icon.id + '"><i class="iconfont icon-edit mr-2"></i>编辑</div>' +
                '<div class="bm-menu-item delete-icon" data-id="' + icon.id + '"><i class="iconfont icon-delete mr-2"></i>删除</div>');
            $menu.css({
                top: e.clientY + 'px',
                left: e.clientX + 'px',
                display: 'block'
            });

            // 点击其他位置关闭
            $(document).one('click', () => $menu.hide());

            // 编辑
            $menu.find('.edit-icon').on('click', () => {
                $menu.hide();
                this.editIcon(icon);
            });

            // 删除
            $menu.find('.delete-icon').on('click', () => {
                $menu.hide();
                if (confirm('确定删除 "' + icon.name + '" 吗？')) {
                    DataStore.removeIcon(icon.id);
                    this.render();
                }
            });
        },

        editIcon(icon) {
            // 打开添加弹窗并填充数据
            $('#link-url').val(icon.url);
            $('#link-name').val(icon.name);
            $('#bm-add-icon-popup').addClass('second');
            $('.custom-icon-box').addClass('show');
            $('.default-icon-box').css('transform', 'scale(0.9)');
            // 存储编辑中的 ID
            $('input[name="icon-id"]').val(icon.id);
        },

        bindEvents() {
            // 双击空白区域打开添加弹窗
            $(document).on('dblclick', '.links-carousel', () => {
                this.openAddPopup();
            });
        },

        openAddPopup() {
            $('#bm-add-icon-popup').addClass('show');
            $('#bm-add-icon-popup').css('display', 'block');
            $('body').addClass('modal-open');
            $('input[name="icon-id"]').val('');
            // 清空表单
            $('#link-url').val('');
            $('#link-name').val('');
            $('#link-app').prop('checked', false);
            $('#online-icon').prop('checked', true);
            $('.color-icon-name').val('');
            $('.link-icon-url').val('');
        },

        closeAddPopup() {
            $('#bm-add-icon-popup').removeClass('show');
            $('#bm-add-icon-popup').css('display', 'none');
            $('body').removeClass('modal-open');
            $('.custom-icon-box').removeClass('show');
            $('.default-icon-box').css('transform', '');
            $('#bm-add-icon-popup').removeClass('second');
        }
    };

    // ===== 添加图标弹窗 =====
    const AddIconPopup = {
        init() {
            this.bindEvents();
        },

        bindEvents() {
            // 关闭弹窗
            $('[data-dismiss="modal"]').on('click', () => {
                IconGrid.closeAddPopup();
            });

            // 显示自定义图标面板
            $('.show-custom-icon-box').on('click', () => {
                $('#bm-add-icon-popup').addClass('second');
                $('.custom-icon-box').addClass('show');
                $('.default-icon-box').css('transform', 'scale(0.9)');
                $('input[name="icon-id"]').val('');
            });

            // 返回默认面板
            $('.hide-custom-icon-box').on('click', () => {
                $('#bm-add-icon-popup').removeClass('second');
                $('.custom-icon-box').removeClass('show');
                $('.default-icon-box').css('transform', '');
            });

            // 显示小组件面板
            $('.show-gadget-box').on('click', () => {
                $('#bm-add-icon-popup').addClass('second');
                $('.add-gadget-box').addClass('show');
                $('.default-icon-box').css('transform', 'scale(0.9)');
            });

            // 返回（从小组件）
            $('.hide-add-gadget-box').on('click', () => {
                $('#bm-add-icon-popup').removeClass('second');
                $('.add-gadget-box').removeClass('show');
                $('.default-icon-box').css('transform', '');
            });

            // 图标类型切换
            $('input[name="icon-type"]').on('change', (e) => {
                $('.icon-set-box').hide();
                const val = $(e.currentTarget).val();
                $('.icon-set-box[data-value="' + val + '"]').show();
            });

            // 默认显示在线图标
            $('.icon-set-box').hide();
            $('.icon-set-box[data-value="online-icon"]').show();

            // 颜色选择
            $('#preview-palette').on('click', '.color-item', (e) => {
                const color = $(e.currentTarget).data('color');
                $('input[name="link-color"]').val(color);
                $('.color-preview-img').css('background-color', color);
            });

            // 自定义颜色
            $('.background-color-input').on('input', (e) => {
                const color = $(e.currentTarget).val();
                $('input[name="link-color"]').val(color);
                $('.color-preview-img').css('background-color', color);
            });

            // 纯色图标文字输入
            $('.color-icon-name').on('input', (e) => {
                const val = $(e.currentTarget).val() || 'O';
                $('.color-preview-img').text(val.charAt(0).toUpperCase());
            });

            // 保存图标
            $('.add-icon-btn').on('click', () => {
                this.saveIcon();
            });

            // 分类搜索
            $('.search-input').on('input', Utils.debounce((e) => {
                const query = $(e.currentTarget).val().trim().toLowerCase();
                $('.default-icon-item').each(function () {
                    const name = $(this).data('name') || '';
                    $(this).toggle(name.toLowerCase().includes(query));
                });
            }, 300));

            // 分类标签切换
            $('.icon-tab-box').on('click', '.icon-tab-item', (e) => {
                $('.icon-tab-item').removeClass('active');
                $(e.currentTarget).addClass('active');
                const id = $(e.currentTarget).data('id');
                IconGrid.currentCategory = id;
                this.renderCategoryIcons(id);
            });

            // 默认选中"热门"
            $('.icon-tab-item').first().addClass('active');
            this.renderCategoryIcons('hot');
        },

        renderCategoryIcons(categoryId) {
            const $content = $('.icon-tab-content-box');
            $content.empty();
            let icons = DataStore.getIcons();
            if (categoryId === 'hot') {
                icons = icons.slice(0, 20);
            } else if (categoryId === 1) {
                // 默认 - 显示所有
            } else {
                icons = icons.filter(i => String(i.category) === String(categoryId));
            }

            if (icons.length === 0) {
                $content.html('<div class="text-muted text-center py-4" style="width:100%;">暂无图标</div>');
                return;
            }

            icons.forEach(icon => {
                const $item = $('<div class="default-icon-item" data-id="' + icon.id + '" data-name="' + icon.name + '">');
                $item.append('<div class="default-icon-img"><img src="' + (icon.icon || '') + '" alt="' + icon.name + '" onerror="this.src=\'data:image/svg+xml,\'"></div>');
                $item.append('<div><div class="text-sm">' + icon.name + '</div><div class="text-xs text-muted line1" style="max-width:120px;">' + (icon.url || '') + '</div></div>');
                $item.append('<div class="default-icon-add" title="添加"><i class="iconfont icon-add-o"></i></div>');
                $item.on('click', '.default-icon-add', (e) => {
                    e.stopPropagation();
                    // 复制此图标到用户列表
                    DataStore.addIcon({ ...icon, id: undefined, category: 'user' });
                    IconGrid.render();
                });
                $content.append($item);
            });
        },

        saveIcon() {
            const url = $('#link-url').val().trim();
            const name = $('#link-name').val().trim();
            const iconType = $('input[name="icon-type"]:checked').val();
            const isApp = $('#link-app').is(':checked');
            const iconId = $('input[name="icon-id"]').val();

            if (!url) { alert('请输入链接地址'); return; }
            if (!name) { alert('请输入链接名称'); return; }

            let iconData = {
                url: url,
                name: name,
                isApp: isApp,
                category: 'user'
            };

            switch (iconType) {
                case 'online-icon':
                    iconData.icon = Utils.getFaviconUrl(url);
                    break;
                case 'upload-icon':
                    // 上传图标需要 FileReader 处理
                    iconData.icon = '';
                    break;
                case 'color-icon':
                    iconData.color = $('input[name="link-color"]').val() || '#666';
                    iconData.iconText = $('.color-icon-name').val() || Utils.getIconText(name);
                    break;
                case 'link-icon':
                    iconData.icon = $('.link-icon-url').val().trim() || Utils.getFaviconUrl(url);
                    break;
            }

            if (iconId) {
                // 编辑已有图标
                DataStore.updateIcon(iconId, iconData);
            } else {
                // 添加新图标
                DataStore.addIcon(iconData);
            }

            IconGrid.render();
            IconGrid.closeAddPopup();
        }
    };

    // ===== 折叠框(文件夹) =====
    const FolderBox = {
        init() {
            this.bindEvents();
        },

        open(title, icons) {
            $('#folder-box').addClass('show');
            $('#folder-box .folder-title-input').val(title || '文件夹');
            const $grid = $('#folder-grid');
            $grid.empty();
            (icons || []).forEach(icon => {
                const $item = IconGrid.createIconItem(icon);
                $grid.append($item);
            });
        },

        close() {
            $('#folder-box').removeClass('show');
        },

        bindEvents() {
            // 点击背景关闭
            $('#folder-box').on('click', (e) => {
                if (e.target === e.currentTarget) this.close();
            });
        }
    };

    // ===== 登录弹窗 =====
    const LoginModal = {
        init() {
            // 自动显示登录提示（非强制）
            setTimeout(() => {
                // 只在 localStorage 中没有标记时显示
                if (!localStorage.getItem('bm_login_dismissed')) {
                    $('.bm-login-modal').addClass('show').css('display', 'block');
                }
            }, 3000);

            $('.bm-login-modal .close').on('click', () => {
                $('.bm-login-modal').removeClass('show').css('display', 'none');
                localStorage.setItem('bm_login_dismissed', '1');
            });

            $('.login-btn').on('click', () => {
                alert('登录功能将在后续扩展中实现。\n当前为本地存储模式，所有数据保存在浏览器中。');
            });
        }
    };

    // ===== 应用初始化 =====
    const App = {
        init() {
            // 初始化数据
            DataStore.init();

            // 加载动画
            setTimeout(() => {
                $('.full-loading').addClass('load-out');
            }, 300);

            // 初始化各模块
            Clock.init();
            Wallpaper.init();
            Search.init();
            IconGrid.init();
            AddIconPopup.init();
            FolderBox.init();
            LoginModal.init();

            // 设置主题色
            const settings = DataStore.getSettings();
            if (settings.themeColor) {
                document.documentElement.style.setProperty('--theme-color', settings.themeColor);
                document.documentElement.style.setProperty('--hover-color', settings.themeColor + 'dd');
            }

            console.log('📑 网页收藏导航已启动 (v1.0)');
            console.log('💾 数据存储在 localStorage，key: ' + CONFIG.STORAGE_KEY);
        }
    };

    // 当 DOM 和 jQuery 都准备好后初始化
    if (typeof $ !== 'undefined') {
        $(document).ready(() => App.init());
    } else {
        document.addEventListener('DOMContentLoaded', () => {
            // 如果 jQuery 未加载，等待它
            const checkJQuery = setInterval(() => {
                if (typeof $ !== 'undefined' && typeof jQuery !== 'undefined') {
                    clearInterval(checkJQuery);
                    $(document).ready(() => App.init());
                }
            }, 100);
        });
    }

})(typeof jQuery !== 'undefined' ? jQuery : null);