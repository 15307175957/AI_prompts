// store.js — 图片库状态管理（筛选/分页/增删改/收藏星级）
(function () {
  'use strict';

  let allCases = [];
  let filtered = [];
  let currentTab = 'all';
  let currentSearch = '';
  let selectedTags = [];
  let selectedFolders = [];
  let currentPage = 1;
  let perPage = 50;

  // 默认路径筛选：首次加载只显示该文件夹的内容（用户任何筛选/搜索/切tab操作后失效）
  // rootName 在库中不存在时自动跳过（例如磁盘重组后旧文件夹已移除）
  const DEFAULT_PATH = { rootName: '图标', prefix: '' };
  let defaultPathActive = true;

  const listeners = [];

  function notify() { listeners.forEach(fn => fn()); }

  function deactivateDefaultPath() { defaultPathActive = false; }

  function applyFilter() {
    let list = allCases;
    // 默认路径筛选（用户未做任何筛选时生效；文件夹已不存在则跳过）
    if (defaultPathActive && selectedTags.length === 0 && selectedFolders.length === 0 && !currentSearch && currentTab === 'all') {
      if (allCases.some(c => c.rootName === DEFAULT_PATH.rootName)) {
        list = list.filter(c => c.rootName === DEFAULT_PATH.rootName && (DEFAULT_PATH.prefix ? (c.relPath || '').startsWith(DEFAULT_PATH.prefix) : true));
      }
    }
    // 标签多选过滤
    if (selectedTags.length > 0) {
      list = list.filter(c => c.tags && c.tags.some(t => selectedTags.includes(t)));
    }
    // 文件夹过滤
    if (selectedFolders.length > 0) {
      list = list.filter(c => selectedFolders.includes(c.rootName));
    }
    if (currentSearch) {
      const q = currentSearch.toLowerCase();
      list = list.filter(c =>
        c.fileName.toLowerCase().includes(q) ||
        (c.prompt && c.prompt.toLowerCase().includes(q)) ||
        (c.model && c.model.toLowerCase().includes(q))
      );
    }
    // 按更新时间倒序（最新的在前面）
    list.sort((a, b) => b.createdAt - a.createdAt);
    filtered = list;
    const maxPage = Math.max(1, Math.ceil(list.length / perPage));
    if (currentPage > maxPage) currentPage = maxPage;
    notify();
  }

  window.Store = {
    init: async function () {
      allCases = await DB.allImages();
      applyFilter();
    },
    onUpdate: function (fn) { listeners.push(fn); },

    getFiltered: () => filtered,
    getCurrentPage: () => currentPage,
    getPerPage: () => perPage,
    getTotal: () => filtered.length,

    setPage: (p) => { currentPage = p; notify(); },
    setPerPage: (n) => { perPage = n; currentPage = 1; notify(); },
    setTab: (t) => { currentTab = t; selectedTags = []; selectedFolders = []; currentPage = 1; deactivateDefaultPath(); notify(); },
    getTab: () => currentTab,

    setTagFilter: function (tags) {
      selectedTags = tags;
      currentTab = 'all';
      currentPage = 1;
      deactivateDefaultPath();
      applyFilter();
    },
    getSelectedTags: () => selectedTags,

    setFolderFilter: function (folders) {
      selectedFolders = folders;
      currentTab = 'all';
      currentPage = 1;
      deactivateDefaultPath();
      applyFilter();
    },
    getSelectedFolders: () => selectedFolders,

    getAllTags: function () {
      const tagMap = {};
      for (const c of allCases) {
        if (c.tags) {
          for (const t of c.tags) {
            tagMap[t] = (tagMap[t] || 0) + 1;
          }
        }
      }
      return Object.entries(tagMap)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);
    },

    getAllFolders: function () {
      const folderMap = {};
      for (const c of allCases) {
        if (c.rootName) {
          folderMap[c.rootName] = (folderMap[c.rootName] || 0) + 1;
        }
      }
      return Object.entries(folderMap)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);
    },

    setSearch: function (q) {
      currentSearch = q;
      currentPage = 1;
      deactivateDefaultPath();
      applyFilter();
    },

    refresh: async function () {
      allCases = await DB.allImages();
      applyFilter();
    },

    getPageCases: function () {
      const start = (currentPage - 1) * perPage;
      return filtered.slice(start, start + perPage);
    },

    getCounts: function () {
      return {
        all: allCases.length,
      };
    },

    updatePrompt: async function (id, prompt, note) {
      const rec = allCases.find(c => c.id === id);
      if (rec) {
        rec.prompt = prompt;
        rec.note = note;
        rec.updatedAt = Date.now();
        await DB.putImage(rec);
        applyFilter();
      }
    },

    updateTags: async function (id, tags) {
      const rec = allCases.find(c => c.id === id);
      if (rec) {
        rec.tags = tags;
        rec.updatedAt = Date.now();
        await DB.putImage(rec);
        applyFilter();
      }
    },

    deleteCase: async function (id) {
      allCases = allCases.filter(c => c.id !== id);
      await DB.deleteImage(id);
      await DB.deleteThumb(id);
      applyFilter();
    },
  };
})();
