// ui-gallery.js — 分类Tab / 搜索 / 卡片网格 / 分页渲染
(function () {
  'use strict';

  const grid = document.getElementById('grid');
  const tabs = document.getElementById('tabs');
  const searchInput = document.getElementById('search-input');
  const pagination = document.getElementById('pagination');
  const gridStatus = document.getElementById('grid-status');

  const CATEGORIES = [
    { id: 'all', label: '全部' },
    { id: 'videos', label: '视频提示词', icon: 'film', isVideo: true },
  ];

  let currentView = 'gallery'; // 'gallery' or 'videos'
  let selectedTags = [];
  let selectedFolders = [];

  function renderTabs() {
    const counts = Store.getCounts();
    const allTags = Store.getAllTags();
    const allFolders = Store.getAllFolders();
    const tagActive = selectedTags.length > 0;
    const folderActive = selectedFolders.length > 0;

    let html = CATEGORIES.map(c => {
      const active = (currentView === 'videos' && c.isVideo) ||
                     (currentView === 'gallery' && Store.getTab() === c.id && !c.isVideo);
      const count = c.isVideo ? window.VIDEO_CASES.length : (counts[c.id] || 0);
      return `<button class="tab${active ? ' active' : ''}" data-tab="${c.id}">
        ${c.icon ? icon(c.icon, 13) + ' ' : ''}${c.label} <span class="count">${count}</span>
      </button>`;
    }).join('');

    // 标签下拉多选
    html += `<div class="tag-dropdown-wrap${tagActive ? ' has-selection' : ''}">
      <button class="tab tag-dropdown-btn${tagActive ? ' active' : ''}" id="tag-dropdown-btn">
        ${icon('file-text', 13)} 标签分类 <span class="count">${tagActive ? selectedTags.length : allTags.length}</span>
        <span class="tag-chevron">${icon('chevron-down', 12)}</span>
      </button>
      <div class="tag-dropdown" id="tag-dropdown" hidden>
        ${allTags.length === 0 ? '<div class="tag-dropdown-empty">暂无标签</div>' :
          allTags.map(t => `
            <label class="tag-option">
              <input type="checkbox" class="tag-cb" value="${t.name}" ${selectedTags.includes(t.name) ? 'checked' : ''} />
              <span class="tag-name">${t.name}</span>
              <span class="tag-count">${t.count}</span>
            </label>
          `).join('')}
        ${allTags.length > 0 ? '<div class="tag-dropdown-actions"><button class="tag-clear-btn" id="tag-clear-btn">清除选择</button></div>' : ''}
      </div>
    </div>`;

    // 文件夹下拉多选
    html += `<div class="tag-dropdown-wrap${folderActive ? ' has-selection' : ''}">
      <button class="tab tag-dropdown-btn${folderActive ? ' active' : ''}" id="folder-dropdown-btn">
        ${icon('folder', 13)} 文件夹 <span class="count">${folderActive ? selectedFolders.length : allFolders.length}</span>
        <span class="tag-chevron">${icon('chevron-down', 12)}</span>
      </button>
      <div class="tag-dropdown" id="folder-dropdown" hidden>
        ${allFolders.length === 0 ? '<div class="tag-dropdown-empty">暂无文件夹</div>' :
          allFolders.map(f => `
            <label class="tag-option">
              <input type="checkbox" class="folder-cb" value="${f.name}" ${selectedFolders.includes(f.name) ? 'checked' : ''} />
              <span class="tag-name">${f.name}</span>
              <span class="tag-count">${f.count}</span>
            </label>
          `).join('')}
        ${allFolders.length > 0 ? '<div class="tag-dropdown-actions"><button class="tag-clear-btn" id="folder-clear-btn">清除选择</button></div>' : ''}
      </div>
    </div>`;

    tabs.innerHTML = html;

    // 普通 tab 点击
    tabs.querySelectorAll('.tab:not(.tag-dropdown-btn)').forEach(btn => {
      btn.onclick = () => {
        const tab = btn.dataset.tab;
        if (tab === 'videos') {
          currentView = 'videos';
          renderAll();
        } else {
          currentView = 'gallery';
          selectedTags = [];
          selectedFolders = [];
          Store.setTab(tab);
        }
      };
    });

    // 标签下拉按钮
    const ddBtn = document.getElementById('tag-dropdown-btn');
    const dd = document.getElementById('tag-dropdown');
    if (ddBtn && dd) {
      ddBtn.onclick = (e) => {
        e.stopPropagation();
        dd.hidden = !dd.hidden;
      };
      // checkbox 变更
      dd.querySelectorAll('.tag-cb').forEach(cb => {
        cb.onchange = () => {
          selectedTags = Array.from(dd.querySelectorAll('.tag-cb:checked')).map(c => c.value);
          currentView = 'gallery';
          Store.setTagFilter(selectedTags);
        };
      });
      // 清除选择
      const clearBtn = document.getElementById('tag-clear-btn');
      if (clearBtn) {
        clearBtn.onclick = (e) => {
          e.stopPropagation();
          selectedTags = [];
          dd.querySelectorAll('.tag-cb').forEach(cb => cb.checked = false);
          Store.setTagFilter([]);
        };
      }
    }

    // 文件夹下拉按钮
    const fddBtn = document.getElementById('folder-dropdown-btn');
    const fdd = document.getElementById('folder-dropdown');
    if (fddBtn && fdd) {
      fddBtn.onclick = (e) => {
        e.stopPropagation();
        fdd.hidden = !fdd.hidden;
      };
      fdd.querySelectorAll('.folder-cb').forEach(cb => {
        cb.onchange = () => {
          selectedFolders = Array.from(fdd.querySelectorAll('.folder-cb:checked')).map(c => c.value);
          currentView = 'gallery';
          Store.setFolderFilter(selectedFolders);
        };
      });
      const fClearBtn = document.getElementById('folder-clear-btn');
      if (fClearBtn) {
        fClearBtn.onclick = (e) => {
          e.stopPropagation();
          selectedFolders = [];
          fdd.querySelectorAll('.folder-cb').forEach(cb => cb.checked = false);
          Store.setFolderFilter([]);
        };
      }
    }
  }

  function renderGrid() {
    if (currentView === 'videos') {
      renderVideoGrid();
      return;
    }
    const cases = Store.getPageCases();
    if (cases.length === 0) {
      gridStatus.hidden = false;
      gridStatus.innerHTML = currentView === 'videos' ? '暂无视频提示词' : '暂无图片案例。请点击右上角「扫描文件夹」或「上传图片」开始。';
      grid.innerHTML = '';
      return;
    }
    gridStatus.hidden = true;

    grid.innerHTML = cases.map(c => {
      const promptHTML = c.prompt ? c.prompt.slice(0, 280) + (c.prompt.length > 280 ? '…' : '') : '无提示词';
      const prefixTag = c.manualPrefix ? `<span class="badge prefix" title="手动前缀: ${c.manualPrefix}">${icon('edit', 11)} ${c.manualPrefix.slice(0, 12)}${c.manualPrefix.length > 12 ? '…' : ''}</span>` : '';
      const thumbSrc = c.thumb || '';
      // 用真实宽高预留空间，避免懒加载时布局跳动
      const ratioStyle = (c.width && c.height) ? ` style="aspect-ratio:${c.width} / ${c.height};"` : '';
      return `
        <div class="card" data-id="${c.id}">
          <div class="card-thumb has-icon" data-id="${c.id}"${ratioStyle}>
            ${thumbSrc ? `<img src="${thumbSrc}" alt="缩略图" loading="lazy" decoding="async" />` : ''}
            <div class="thumb-badge">${c.width || '?'}×${c.height || '?'}</div>
          </div>
          <div class="card-body">
            <div class="card-title" title="${c.fileName}">${c.fileName}</div>
            <div class="card-prompt" data-id="${c.id}">${promptHTML}</div>
            <div class="card-meta">
              ${c.model ? `<span class="badge model" title="${c.model}">${icon('hexagon', 11)} ${c.model}</span>` : ''}
              ${prefixTag}
              <span class="badge">${c.hasMeta ? '有元数据' : '无元数据'}</span>
            </div>
            <div class="card-actions">
              <button class="act-btn accent copy-btn" data-id="${c.id}" title="复制提示词">${icon('copy', 13)} 复制</button>
              <button class="act-btn icon-only delete-btn" data-id="${c.id}" title="删除记录">${icon('trash', 15)}</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderVideoGrid() {
    const cases = window.VIDEO_CASES;
    gridStatus.hidden = true;
    grid.innerHTML = cases.map(v => `
      <div class="card v-card" data-vid="${v.id}">
        <div class="card-thumb vcard-thumb" data-vid="${v.id}">
          <img src="${v.previewUrl}" alt="${v.title}" loading="lazy" />
        </div>
        <div class="card-body">
          <span class="vcat-tag">${v.category}</span>
          <h3 class="vcard-title">${v.title}</h3>
          <div class="card-prompt">${v.prompt.slice(0, 150)}…</div>
          <div class="card-meta">
            <span class="badge">${v.duration || '15s'}</span>
            <span class="badge">${v.aspectRatio || '16:9'}</span>
          </div>
          <div class="card-actions">
            <button class="act-btn accent copy-btn" data-prompt="${v.prompt.replace(/"/g, '&quot;')}" title="复制提示词">${icon('copy', 13)} 复制</button>
          </div>
        </div>
      </div>
    `).join('');

    bindVideoEvents();
  }

  function renderPagination() {
    if (currentView === 'videos') { pagination.innerHTML = ''; return; }
    const total = Store.getTotal();
    const maxPage = Math.ceil(total / Store.getPerPage());
    if (maxPage <= 1) { pagination.innerHTML = ''; return; }

    let html = `<button class="page-btn" data-page="prev" ${Store.getCurrentPage() <= 1 ? 'disabled' : ''}>‹</button>`;
    for (let i = 1; i <= maxPage; i++) {
      if (maxPage > 10 && i > 3 && i < maxPage - 2 && Math.abs(i - Store.getCurrentPage()) > 1) {
        if (i === 4 || i === maxPage - 3) html += `<span class="page-ellipsis">…</span>`;
        continue;
      }
      html += `<button class="page-btn${i === Store.getCurrentPage() ? ' active' : ''}" data-page="${i}">${i}</button>`;
    }
    html += `<button class="page-btn" data-page="next" ${Store.getCurrentPage() >= maxPage ? 'disabled' : ''}>›</button>`;
    html += `<div class="per-page-wrap"><label>每页</label>
      <select id="per-page-select">
        <option value="50"${Store.getPerPage() === 50 ? ' selected' : ''}>50</option>
        <option value="100"${Store.getPerPage() === 100 ? ' selected' : ''}>100</option>
        <option value="150"${Store.getPerPage() === 150 ? ' selected' : ''}>150</option>
        <option value="200"${Store.getPerPage() === 200 ? ' selected' : ''}>200</option>
        <option value="250"${Store.getPerPage() === 250 ? ' selected' : ''}>250</option>
      </select></div>`;
    pagination.innerHTML = html;
  }

  function renderAll() {
    renderTabs();
    renderGrid();
    renderPagination();
  }

  // 事件委托
  function bindGalleryEvents() {
    grid.addEventListener('click', (e) => {
      const target = e.target.closest('[data-id]');
      if (!target) return;
      const id = target.dataset.id;

      if (target.closest('.copy-btn')) {
        const rec = Store.getFiltered().find(c => c.id === id);
        if (rec) {
          navigator.clipboard.writeText(rec.prompt).then(() => window.UI?.toast('已复制提示词'));
        }
        return;
      }
      if (target.closest('.delete-btn')) {
        if (confirm('确定要删除这条图片索引吗？（不会删除原文件）')) {
          Store.deleteCase(id);
        }
        return;
      }
      if (target.closest('.card-thumb')) {
        // 打开详情弹窗
        window.Detail.open(id);
        return;
      }
    });
  }

  function bindVideoEvents() {
    // 复制按钮
    grid.querySelectorAll('.copy-btn').forEach(btn => {
      btn.onclick = () => {
        const p = btn.dataset.prompt.replace(/&quot;/g, '"');
        navigator.clipboard.writeText(p).then(() => window.UI?.toast('已复制提示词'));
      };
    });
    // 视频卡片点击打开详情
    grid.querySelectorAll('[data-vid]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.copy-btn')) return;
        const vid = el.dataset.vid;
        const v = window.VIDEO_CASES.find(c => c.id === vid);
        if (v) window.Detail.openVideo(v);
      });
    });
  }

  // 搜索防抖
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => Store.setSearch(searchInput.value.trim()), 200);
  });

  // 点击外部关闭标签下拉
  document.addEventListener('click', (e) => {
    document.querySelectorAll('.tag-dropdown-wrap').forEach(wrap => {
      const dd = wrap.querySelector('.tag-dropdown');
      if (dd && !wrap.contains(e.target)) {
        dd.hidden = true;
      }
    });
  });

  pagination.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-page]');
    if (!btn || btn.disabled) return;
    const p = btn.dataset.page;
    if (p === 'prev') Store.setPage(Store.getCurrentPage() - 1);
    else if (p === 'next') Store.setPage(Store.getCurrentPage() + 1);
    else Store.setPage(parseInt(p));
  });

  pagination.addEventListener('change', (e) => {
    if (e.target.id === 'per-page-select') {
      Store.setPerPage(parseInt(e.target.value));
    }
  });

  // 初始化时绑定
  Store.onUpdate(() => {
    renderAll();
    if (currentView === 'gallery') {
      // 异步加载缩略图到卡片（使用 Intersection Observer 实现懒加载）
      setTimeout(setupLazyThumbnails, 10);
    }
  });

  // 使用 Intersection Observer 实现缩略图懒加载
  let thumbnailObserver = null;

  function setupLazyThumbnails() {
    // 断开之前的 observer（如果有）
    if (thumbnailObserver) {
      thumbnailObserver.disconnect();
    }

    // 创建新的 Intersection Observer
    thumbnailObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const thumb = entry.target;
          const id = thumb.dataset.id;
          if (id && !thumb.querySelector('img')) {
            loadSingleThumbnail(thumb, id);
          }
          thumbnailObserver.unobserve(thumb);
        }
      });
    }, {
      rootMargin: '200px 0px', // 提前 200px 开始加载
      threshold: 0.01
    });

    // 观察所有需要加载缩略图的卡片
    const cards = grid.querySelectorAll('.card-thumb');
    cards.forEach(thumb => {
      if (!thumb.querySelector('img')) {
        thumbnailObserver.observe(thumb);
      }
    });
  }

  async function loadSingleThumbnail(thumb, id) {
    const blob = await DB.getThumb(id);
    if (blob) {
      const url = URL.createObjectURL(blob);
      const img = document.createElement('img');
      img.src = url;
      img.alt = '缩略图';
      img.loading = 'lazy'; // 浏览器原生懒加载
      thumb.prepend(img);
    }
  }

  // 兼容旧接口
  async function loadThumbnails() {
    const cards = grid.querySelectorAll('.card-thumb');
    for (const thumb of cards) {
      const id = thumb.dataset.id;
      if (!id || thumb.querySelector('img')) continue; // 已有缩略图（嵌入的或已加载的）
      await loadSingleThumbnail(thumb, id);
    }
  }

  window.Gallery = {
    init: function () {
      bindGalleryEvents();
      renderAll();
    },
    refresh: renderAll,
    loadThumbnails,
    setView: (v) => { currentView = v; renderAll(); },
  };
})();
