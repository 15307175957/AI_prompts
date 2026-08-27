// main.js — 入口：初始化 / 全局事件 / 导入逻辑 / Lightbox / Toast
(function () {
  'use strict';

  const importPanel = document.getElementById('import-panel');
  const importLabel = document.getElementById('import-label');
  const importBar = document.getElementById('import-bar');
  const importReport = document.getElementById('import-report');

  // ====== 分批加载策略 ======
  // 目标：首页秒开（先显示已有数据），后台静默导入新数据

  // 1. 立即初始化：从 IndexedDB 加载已有数据，快速显示第一页
  Store.init().then(() => {
    Gallery.init();
    updateStats();
    // 后台启动增量导入（不阻塞UI）
    setTimeout(startBackgroundImport, 100);
  });

  // 2. 后台增量导入：异步加载 data-images.js，分批写入 IndexedDB
  async function startBackgroundImport() {
    const preData = await loadPreScannedData();
    if (!preData || preData.length === 0) return;

    const existing = await DB.allImages();
    const existIds = new Set(existing.map(r => r.id));
    const newRecords = preData.filter(r => !existIds.has(r.id));
    
    if (newRecords.length === 0) {
      console.log('数据已完整，无需导入');
      return; // 数据已完整，零开销跳过
    }

    console.log(`发现 ${newRecords.length} 条新记录，开始分批导入...`);
    showImportProgress(newRecords.length);

    // 分批导入：每批 500 条，导入完一批后刷新 Store
    const BATCH_SIZE = 500;
    let imported = 0;

    for (let i = 0; i < newRecords.length; i += BATCH_SIZE) {
      const batch = newRecords.slice(i, i + BATCH_SIZE);
      
      try {
        await DB.putImages(batch, null, BATCH_SIZE);
        imported += batch.length;
        
        // 更新进度
        updateImportProgress(imported, newRecords.length);
        
        // 每批导入后刷新 Store，让用户看到新数据
        await Store.refresh();
        updateStats();
        
        // 让出主线程，保持UI响应
        await new Promise(r => setTimeout(r, 0));
      } catch (err) {
        console.error('导入批次失败:', err);
      }
    }

    hideImportProgress();
    console.log(`导入完成: 新增 ${imported} 条`);
  }

  // 3. 异步加载 data-images.js（15MB 大文件）
  async function loadPreScannedData() {
    return new Promise((resolve) => {
      if (window.PRE_SCANNED_CASES) {
        resolve(window.PRE_SCANNED_CASES);
        return;
      }
      const script = document.createElement('script');
      script.src = './data-images.js';
      script.onload = () => resolve(window.PRE_SCANNED_CASES || []);
      script.onerror = () => {
        console.warn('data-images.js 加载失败，使用空数据');
        resolve([]);
      };
      document.head.appendChild(script);
    });
  }

  // 4. 导入进度显示
  function showImportProgress(total) {
    importPanel.hidden = false;
    importLabel.textContent = `正在后台导入图片库...`;
    importBar.style.width = '0%';
    importReport.textContent = `共 ${total} 张待导入`;
  }

  function updateImportProgress(done, total) {
    const pct = Math.round(done / total * 100);
    importBar.style.width = pct + '%';
    importReport.textContent = `已导入 ${done} / ${total} 张（${pct}%）`;
  }

  function hideImportProgress() {
    importLabel.textContent = '导入完成 ✓';
    importBar.style.width = '100%';
    importReport.textContent = '所有数据已同步';
    setTimeout(() => { importPanel.hidden = true; }, 1500);
  }

  // 5. 统计数据更新
  function updateStats() {
    const stats = Store.getCounts();
    document.getElementById('hero-stats').innerHTML = `
      <div class="stat-item"><span class="stat-num">${stats.all}</span><span class="stat-label">图片总数</span></div>
      <div class="stat-item"><span class="stat-num">${window.VIDEO_CASES?.length || 0}</span><span class="stat-label">视频提示词</span></div>
    `;
  }

  Store.onUpdate(() => updateStats());

  // 2. 主题切换
  const btnTheme = document.getElementById('btn-theme');
  const storedTheme = localStorage.getItem('theme') || 'dark';
  document.documentElement.setAttribute('data-theme', storedTheme);

  btnTheme.onclick = () => {
    const curr = document.documentElement.getAttribute('data-theme');
    const next = curr === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('theme', next);
  };

  // 3. 导入：扫描文件夹
  const btnScan = document.getElementById('btn-scan');
  const importClose = document.getElementById('import-close');

  const IMAGES_HANDLE_KEY = 'images-root'; // 固定 key：持久化 images 目录句柄

  btnScan.onclick = async () => {
    if (!window.showDirectoryPicker) {
      alert('你的浏览器不支持 File System Access API，建议使用 Chrome 或 Edge。');
      return;
    }
    try {
      // 1. 优先复用已保存的 images 目录句柄（无弹窗，直接增量扫描）
      let dirHandle = await DB.getHandle(IMAGES_HANDLE_KEY);
      if (dirHandle) {
        // 句柄必须是 images 目录，否则视为失效
        if (dirHandle.name !== 'images') {
          await DB.deleteHandle(IMAGES_HANDLE_KEY);
          dirHandle = null;
        }
      }
      if (dirHandle) {
        const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
        if (perm !== 'granted') dirHandle = null; // 权限被拒则走重新选择
      }
      // 2. 首次使用（或权限被拒）：弹目录选择器，且只接受 images 目录
      if (!dirHandle) {
        dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        if (dirHandle.name !== 'images') {
          alert(`请选择 E:\\Trae\\prompts_web\\images 目录（你选的是 "${dirHandle.name}"）。只扫描该目录下的文件夹和图片。`);
          return;
        }
        await DB.putHandle(IMAGES_HANDLE_KEY, dirHandle);
      }

      importPanel.hidden = false;
      importLabel.textContent = `正在核对 ${dirHandle.name} 目录…`;
      importBar.style.width = '0%';
      importReport.textContent = '';

      // 全量核对同步：新增 / 修改 / 移动改名（保留标签备注）/ 删除
      const stats = await Scanner.syncDirectory(dirHandle, (p) => {
        if (p.text) importReport.textContent = p.text;
        if (p.pct != null) importBar.style.width = p.pct + '%';
      });

      importLabel.textContent = '同步完成 ✓';
      importBar.style.width = '100%';
      importReport.textContent = `共 ${stats.total} 张 | 新增 ${stats.added} | 修改 ${stats.updated} | 移动 ${stats.moved} | 清理失效 ${stats.removed} | 不变 ${stats.unchanged}`;
      window.UI?.toast(`同步完成：新增 ${stats.added}，修改 ${stats.updated}，移动 ${stats.moved}，清理 ${stats.removed}`);
      Store.refresh();
      Gallery.loadThumbnails();
      setTimeout(() => { importPanel.hidden = true; }, 2500);
    } catch (err) {
      if (err.name === 'AbortError') return;
      // 目录被移动/删除等：清掉失效句柄，下次点击重新选择
      if (err.name === 'NotFoundError' || err.name === 'NotAllowedError') {
        try { await DB.deleteHandle(IMAGES_HANDLE_KEY); } catch(_) {}
        alert('无法访问之前选择的 images 目录，请重新点击「扫描文件夹」并选择该目录。');
      } else {
        console.error(err);
        alert('扫描出错：' + err.message);
      }
    }
  };

  importClose.onclick = () => { importPanel.hidden = true; };

  // 3.5 清理失效：原图已删除/移动的记录（缩略图在、原图不在）
  const btnCleanGhost = document.getElementById('btn-clean-ghost');
  btnCleanGhost.onclick = async () => {
    const handle = await DB.getHandle(IMAGES_HANDLE_KEY);
    if (!handle) {
      alert('请先点击「扫描新增」授权 images 目录，再使用清理功能。');
      return;
    }
    const perm = await handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') { alert('需要 images 目录权限。'); return; }

    importPanel.hidden = false;
    importLabel.textContent = '正在核对磁盘文件…';
    importBar.style.width = '0%';
    importReport.textContent = '遍历目录中…';

    // 遍历磁盘现有文件集合（只列目录，不读内容，很快）
    const diskKeys = new Set();
    try {
      for await (const entry of Scanner.walkRoot(handle)) {
        diskKeys.add(`${entry.rootName}|${entry.relPath}`);
        if (diskKeys.size % 2000 === 0) {
          importReport.textContent = `已核对 ${diskKeys.size} 个文件…`;
          await new Promise(r => setTimeout(r, 0));
        }
      }
    } catch (err) {
      importPanel.hidden = true;
      alert('读取目录失败：' + err.message);
      return;
    }

    const all = await DB.allImages();
    // upload 记录没有磁盘原图，跳过不参与判定
    const ghosts = all.filter(r => r.rootName !== 'upload' && !diskKeys.has(`${r.rootName}|${r.relPath}`));

    if (ghosts.length === 0) {
      importLabel.textContent = '核对完成 ✓';
      importReport.textContent = '没有失效记录，库内索引与磁盘一一对应';
      setTimeout(() => { importPanel.hidden = true; }, 1500);
      return;
    }

    if (!confirm(`发现 ${ghosts.length} 条原图已不存在的失效记录。\n\n仅删除库内索引和缩略图，不影响磁盘上任何文件。确定清理吗？`)) {
      importPanel.hidden = true;
      return;
    }

    importLabel.textContent = `正在清理 ${ghosts.length} 条失效记录…`;
    let done = 0;
    for (const rec of ghosts) {
      await DB.deleteImage(rec.id);
      try { await DB.deleteThumb(rec.id); } catch(_) {}
      done++;
      if (done % 200 === 0) {
        const pct = Math.round(done / ghosts.length * 100);
        importBar.style.width = pct + '%';
        importReport.textContent = `已清理 ${done} / ${ghosts.length}（${pct}%）`;
        await new Promise(r => setTimeout(r, 0));
      }
    }
    await Store.refresh();
    importLabel.textContent = '清理完成 ✓';
    importBar.style.width = '100%';
    importReport.textContent = `已移除 ${done} 条失效记录`;
    window.UI?.toast(`已清理 ${done} 条失效记录`);
    setTimeout(() => { importPanel.hidden = true; }, 1500);
  };

  // 4. 导入：上传文件
  const btnUpload = document.getElementById('btn-upload');
  const fileInput = document.getElementById('file-input');

  btnUpload.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const files = Array.from(fileInput.files).filter(f => f.name.toLowerCase().endsWith('.png'));
    if (files.length === 0) return;
    importPanel.hidden = false;
    importLabel.textContent = `正在处理上传的 ${files.length} 张图片...`;
    importBar.style.width = '0%';
    importReport.textContent = '';

    await Scanner.uploadFiles(files, (stats) => {
      const pct = stats.total > 0 ? Math.round(stats.imported / stats.total * 100) : 0;
      importBar.style.width = pct + '%';
      importReport.textContent = `已处理 ${stats.total} 张 | 新增 ${stats.imported} 张 | 跳过 ${stats.skipped} 张`;
      if (stats.done) {
        importLabel.textContent = '上传完成 ✓';
        Store.refresh();
        Gallery.loadThumbnails();
      }
    });
    fileInput.value = '';
  };

  // 5. UI 工具函数
  window.UI = {
    toast: function (msg, type = 'ok') {
      const wrap = document.getElementById('toast-wrap');
      const div = document.createElement('div');
      div.className = `toast ${type}`;
      div.textContent = msg;
      wrap.appendChild(div);
      setTimeout(() => { div.style.opacity = '0'; setTimeout(() => div.remove(), 400); }, 2500);
    },
    showLightbox: function (url, recId) {
      const lb = document.getElementById('lightbox');
      const img = document.getElementById('lightbox-img');
      const delBtn = document.getElementById('lightbox-del');
      img.src = url;
      lb.dataset.recId = recId || '';
      delBtn.hidden = !recId; // 无记录 id（如视频预览）则不显示删除
      lb.hidden = false;
      lb.onclick = (e) => { if (e.target === lb || e.target === img) lb.hidden = true; };
    }
  };

  // ---- Lightbox 按钮：关闭 / 删除 ----
  const lightbox = document.getElementById('lightbox');
  document.getElementById('lightbox-close').onclick = () => { lightbox.hidden = true; };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !lightbox.hidden) lightbox.hidden = true;
  });
  document.getElementById('lightbox-del').onclick = async () => {
    const id = lightbox.dataset.recId;
    if (!id) return;
    if (!confirm('确定删除这张图片？\n将同时删除磁盘原文件，不可恢复！')) return;
    lightbox.hidden = true;
    const diskErr = await deleteCaseFully(id);
    window.UI?.toast(diskErr ? `索引已删除，但原文件删除失败：${diskErr}` : '已删除（含磁盘原文件）');
    // 详情弹窗若开着（显示的可能正是被删记录），一并关闭
    const detailModal = document.getElementById('detail-modal');
    if (!detailModal.hidden) window.Detail?.close();
    // 去重弹窗若开着，就地刷新剩余重复组
    const dedupModal = document.getElementById('dedup-modal');
    if (!dedupModal.hidden) await refreshDedup();
  };

  // 6. 去重功能
  const btnDedup = document.getElementById('btn-dedup');
  const dedupModal = document.getElementById('dedup-modal');
  const dedupClose = document.getElementById('dedup-close');
  const dedupStatus = document.getElementById('dedup-status');
  const dedupList = document.getElementById('dedup-list');
  const dedupActions = document.getElementById('dedup-actions');
  const dedupDelSel = document.getElementById('dedup-del-sel');
  const dedupDelOne = document.getElementById('dedup-del-one-per-group');

  // ---- 内容查重（dHash 感知哈希）----
  let phashMap = null;        // id -> phash（来自 PRE_SCANNED_CASES，零迁移）
  const phashExtra = new Map(); // 浏览器端补算的 id -> phash

  function ensurePhashMap() {
    if (phashMap) return phashMap;
    phashMap = new Map();
    for (const r of (window.PRE_SCANNED_CASES || [])) {
      if (r.phash) phashMap.set(r.id, r.phash);
    }
    return phashMap;
  }

  function getPhash(rec) {
    if (phashExtra.has(rec.id)) return phashExtra.get(rec.id);
    return ensurePhashMap().get(rec.id) || rec.phash || '';
  }

  /** 浏览器端补算缺失指纹（canvas 9×8，与 Node 端同公式） */
  async function computePhashInBrowser(rec) {
    try {
      let src;
      const blob = await DB.getThumb(rec.id);
      if (blob) src = blob;
      else if (rec.thumb) src = rec.thumb; // <img> 可接受路径/dataURI
      else return '';
      let bmp;
      if (typeof src === 'string') {
        bmp = await new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = () => rej(new Error('img load fail'));
          img.src = src;
        });
      } else {
        bmp = await createImageBitmap(src);
      }
      const c = new OffscreenCanvas(9, 8);
      const ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0, 9, 8);
      if (bmp.close) bmp.close();
      const d = ctx.getImageData(0, 0, 9, 8).data;
      const gray = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
      let bits = 0n, bit = 0n;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const i = (y * 9 + x) * 4;
          const j = (y * 9 + x + 1) * 4;
          if (gray(d[i], d[i+1], d[i+2]) > gray(d[j], d[j+1], d[j+2])) bits |= (1n << bit);
          bit++;
        }
      }
      return bits.toString(16).padStart(16, '0');
    } catch (_) { return ''; }
  }

  /** 为缺失指纹的记录补算（通常只有 upload/浏览器扫描的少量记录） */
  async function ensurePhashes(all, onProgress) {
    const missing = all.filter(r => !getPhash(r));
    let done = 0;
    for (const rec of missing) {
      const h = await computePhashInBrowser(rec);
      if (h) {
        phashExtra.set(rec.id, h);
        rec.phash = h;
        try { await DB.putImage(rec); } catch(_) {} // 持久化，下次免算
      }
      done++;
      if (onProgress && done % 10 === 0) onProgress(done, missing.length);
    }
  }

  function hexToPair(hex) {
    return [parseInt(hex.slice(0, 8), 16) >>> 0, parseInt(hex.slice(8, 16), 16) >>> 0];
  }
  function hammingHex(a, b) {
    const [a1, a2] = hexToPair(a), [b1, b2] = hexToPair(b);
    let x = (a1 ^ b1) >>> 0, d = 0;
    while (x) { x &= x - 1; d++; }
    x = (a2 ^ b2) >>> 0;
    while (x) { x &= x - 1; d++; }
    return d;
  }

  /** 精确分组：指纹完全相同 */
  function buildExactGroups(all) {
    const map = new Map();
    for (const r of all) {
      const h = getPhash(r);
      if (!h) continue;
      if (!map.has(h)) map.set(h, []);
      map.get(h).push(r);
    }
    return [...map.values()].filter(arr => arr.length >= 2);
  }

  /** 近似分组：8×8bit 分桶出候选对 → 汉明距离 ≤6 验证 → 并查集聚类 */
  function buildNearGroups(all, threshold = 6) {
    const items = [];
    for (const r of all) {
      const h = getPhash(r);
      if (h) items.push({ r, h });
    }
    const buckets = Array.from({ length: 8 }, () => new Map());
    items.forEach((it, i) => {
      for (let s = 0; s < 8; s++) {
        const key = it.h.substr(s * 2, 2);
        let arr = buckets[s].get(key);
        if (!arr) { arr = []; buckets[s].set(key, arr); }
        arr.push(i);
      }
    });
    const parent = items.map((_, i) => i);
    const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (let s = 0; s < 8; s++) {
      for (const arr of buckets[s].values()) {
        for (let a = 0; a < arr.length; a++) {
          for (let b = a + 1; b < arr.length; b++) {
            const ia = arr[a], ib = arr[b];
            if (find(ia) === find(ib)) continue;
            if (hammingHex(items[ia].h, items[ib].h) <= threshold) parent[find(ia)] = find(ib);
          }
        }
      }
    }
    const clusters = new Map();
    items.forEach((it, i) => {
      const root = find(i);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(it.r);
    });
    return [...clusters.values()].filter(arr => arr.length >= 2);
  }

  let dedupMode = 'near'; // 'exact' | 'near'（默认含近似）
  let currentGroups = [];  // [{key, arr}] 供渲染/删除用

  function renderDedupResults(groups, exactCount) {
    if (groups.length === 0) {
      dedupStatus.textContent = '未发现重复图片 ✅';
      dedupActions.style.display = 'none';
      dedupList.innerHTML = '';
      return;
    }
    const totalDup = groups.reduce((s, arr) => s + arr.length, 0);
    const redundant = groups.reduce((s, arr) => s + arr.length - 1, 0);
    dedupStatus.textContent = dedupMode === 'near'
      ? `内容重复 ${groups.length} 组，共 ${totalDup} 张（可清理 ${redundant} 张冗余）`
      : `指纹完全相同 ${groups.length} 组，共 ${totalDup} 张（可清理 ${redundant} 张冗余）`;
    dedupActions.style.display = 'flex';

    dedupList.innerHTML = groups.map((arr, gi) => {
      arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      return `
      <div class="dedup-group" data-gi="${gi}">
        <div class="dedup-group-title">${arr[0].fileName} <span class="dedup-count">(${arr[0].width}×${arr[0].height} · ${arr.length}张)</span></div>
        ${arr.map((rec, i) => `
          <div class="dedup-item">
            <input type="checkbox" class="dedup-cb" data-id="${rec.id}" />
            <span class="dedup-thumb" data-img="${rec.rootName}/${rec.relPath}" data-id="${rec.id}" title="点击查看原图">${rec.thumb ? `<img src="${rec.thumb}" loading="lazy" />` : ''}</span>
            <span class="dedup-info">
              <span class="dedup-rel dedup-rel-link" data-path="${rec.rootName}/${rec.relPath}" title="点击复制原图完整路径">${rec.rootName}/${rec.relPath}</span>
              <span class="dedup-meta">${i === 0 ? '<b style="color: var(--success);">建议保留</b> · ' : ''}${rec.model || '未知模型'}</span>
            </span>
          </div>
        `).join('')}
        <div style="padding: 6px 12px;"><button class="tag-clear-btn dedup-keep-first" data-gi="${gi}">保留第一张，勾选其余</button></div>
      </div>
    `;}).join('');
  }

  /** 按当前模式计算并渲染 */
  async function refreshDedup() {
    const all = await DB.allImages();
    if (dedupMode === 'exact') {
      currentGroups = buildExactGroups(all);
    } else {
      dedupStatus.textContent = '正在比对指纹（近似匹配）…';
      await new Promise(r => setTimeout(r, 30)); // 让状态先绘制
      const t0 = performance.now();
      currentGroups = buildNearGroups(all, 6);
      console.log(`近似查重: ${all.length} 张, 耗时 ${(performance.now() - t0).toFixed(0)}ms`);
    }
    renderDedupResults(currentGroups);
  }

  /** 模式切换按钮组 */
  function renderModeTabs() {
    const wrap = document.getElementById('dedup-mode');
    if (!wrap) return;
    wrap.innerHTML = `
      <button class="tag-clear-btn dedup-mode-btn${dedupMode === 'exact' ? ' active' : ''}" data-mode="exact">仅完全相同</button>
      <button class="tag-clear-btn dedup-mode-btn${dedupMode === 'near' ? ' active' : ''}" data-mode="near">含近似 (≤6)</button>
    `;
  }

  // 去重列表交互：点缩略图开原图 / 点路径复制位置 / 快捷勾选 / 点行切换勾选
  dedupList.addEventListener('click', (e) => {
    const thumb = e.target.closest('.dedup-thumb');
    if (thumb && thumb.dataset.img) {
      window.UI?.showLightbox(`./images/${thumb.dataset.img}`, thumb.dataset.id);
      return;
    }
    const rel = e.target.closest('.dedup-rel-link');
    if (rel && rel.dataset.path) {
      const abs = `E:\\Trae\\prompts_web\\images\\${rel.dataset.path.split('/').join('\\')}`;
      navigator.clipboard.writeText(abs).then(() => window.UI?.toast('原图完整路径已复制，粘贴到资源管理器地址栏即可打开所在位置'));
      return;
    }
    const btn = e.target.closest('.dedup-keep-first');
    if (btn) {
      const group = btn.closest('.dedup-group');
      const cbs = [...group.querySelectorAll('.dedup-cb')];
      cbs.forEach((cb, i) => { cb.checked = i > 0; });
      return;
    }
    // 点击行内空白区域 = 切换勾选（保持原 label 行为）
    const item = e.target.closest('.dedup-item');
    if (item && e.target.tagName !== 'INPUT') {
      const cb = item.querySelector('.dedup-cb');
      if (cb) cb.checked = !cb.checked;
    }
  });

  // 模式切换
  const dedupModeWrap = document.getElementById('dedup-mode');
  if (dedupModeWrap) {
    dedupModeWrap.addEventListener('click', (e) => {
      const btn = e.target.closest('.dedup-mode-btn');
      if (!btn || btn.dataset.mode === dedupMode) return;
      dedupMode = btn.dataset.mode;
      renderModeTabs();
      refreshDedup();
    });
  }

  btnDedup.onclick = async () => {
    dedupModal.hidden = false;
    document.body.style.overflow = 'hidden';
    dedupList.innerHTML = '';
    dedupActions.style.display = 'none';
    renderModeTabs();
    dedupStatus.textContent = '正在准备指纹…';

    const all = await DB.allImages();
    const missing = all.filter(r => !getPhash(r)).length;
    if (missing > 0) {
      dedupStatus.textContent = `正在为 ${missing} 张记录补算指纹…`;
      await ensurePhashes(all, (done, total) => {
        dedupStatus.textContent = `补算指纹 ${done} / ${total}…`;
      });
    }
    await refreshDedup();
  };

  dedupClose.onclick = closeDedup;
  dedupModal.onclick = (e) => { if (e.target === dedupModal) closeDedup(); };
  function closeDedup() {
    dedupModal.hidden = true;
    document.body.style.overflow = '';
  }

  /** 批量删除索引（不逐条触发界面刷新） */
  async function deleteCaseIds(ids) {
    for (const id of ids) {
      await DB.deleteImage(id);
      try { await DB.deleteThumb(id); } catch(_) {}
    }
    await Store.refresh();
  }

  // ---- 彻底删除：索引 + 缩略图 + 磁盘原文件 ----
  const dirHandleCache = new Map(); // 文件夹句柄缓存，批量删除免重复导航

  async function removeDiskFile(rootName, relPath) {
    if (rootName === 'upload') return; // 上传的图片没有磁盘文件
    const root = await DB.getHandle(IMAGES_HANDLE_KEY);
    if (!root) throw new Error('未授权 images 目录（请先点「核对同步」选择目录）');
    if (await root.queryPermission({ mode: 'readwrite' }) !== 'granted') {
      if (await root.requestPermission({ mode: 'readwrite' }) !== 'granted') {
        throw new Error('没有 images 目录写权限');
      }
    }
    const parts = relPath.split('/');
    const fileName = parts.pop();
    const cacheKey = `${rootName}|${parts.join('/')}`;
    let dir = dirHandleCache.get(cacheKey);
    if (!dir) {
      dir = rootName === '_root' ? root : await root.getDirectoryHandle(rootName);
      for (const p of parts) dir = await dir.getDirectoryHandle(p);
      dirHandleCache.set(cacheKey, dir);
    }
    try {
      await dir.removeEntry(fileName);
    } catch (err) {
      if (err.name !== 'NotFoundError') throw err; // 文件本来就不存在 = 已达目的
    }
  }

  /**
   * 彻底删除一条记录：磁盘原文件 + 库内索引 + 缩略图。
   * 返回 null 表示全部成功，否则返回磁盘删除失败的错误信息（索引仍会删除）。
   */
  async function deleteCaseFully(id) {
    const rec = await DB.getImage(id);
    let diskErr = null;
    if (rec && rec.rootName !== 'upload') {
      try { await removeDiskFile(rec.rootName, rec.relPath); }
      catch (err) { diskErr = err.message; }
    }
    await DB.deleteImage(id);
    try { await DB.deleteThumb(id); } catch(_) {}
    await Store.refresh();
    return diskErr;
  }
  window.deleteCaseFully = deleteCaseFully; // 供 ui-gallery 卡片删除按钮使用

  // 删除选中（连磁盘原文件）
  dedupDelSel.onclick = async () => {
    const cbs = dedupList.querySelectorAll('.dedup-cb:checked');
    if (cbs.length === 0) { window.UI?.toast('请先勾选要删除的项'); return; }
    if (!confirm(`确定删除选中的 ${cbs.length} 张图片？\n将同时删除磁盘原文件，不可恢复！`)) return;
    const ids = [...cbs].map(cb => cb.dataset.id);
    let failCount = 0;
    for (let i = 0; i < ids.length; i++) {
      const err = await deleteCaseFully(ids[i]);
      if (err) failCount++;
      if ((i + 1) % 20 === 0) dedupStatus.textContent = `删除中 ${i + 1}/${ids.length}…`;
    }
    window.UI?.toast(failCount ? `已删除 ${ids.length - failCount} 张，${failCount} 张原文件删除失败（索引已清理）` : `已删除 ${ids.length} 张（含原文件）`);
    await refreshDedup();
  };

  // 每组保留第一张（createdAt 最早），删除其余（连磁盘原文件）
  dedupDelOne.onclick = async () => {
    if (currentGroups.length === 0) { window.UI?.toast('没有可清理的重复项'); return; }
    const redundant = currentGroups.reduce((s, arr) => s + arr.length - 1, 0);
    if (!confirm(`每组保留最早的一张，共删除 ${redundant} 张图片？\n将同时删除磁盘上的重复原文件，不可恢复！`)) return;
    const ids = [];
    for (const arr of currentGroups) {
      arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      for (let i = 1; i < arr.length; i++) ids.push(arr[i].id);
    }
    let failCount = 0;
    for (let i = 0; i < ids.length; i++) {
      const err = await deleteCaseFully(ids[i]);
      if (err) failCount++;
      if ((i + 1) % 20 === 0) dedupStatus.textContent = `清理中 ${i + 1}/${ids.length}…`;
    }
    window.UI?.toast(failCount ? `已清理 ${ids.length - failCount} 张，${failCount} 张原文件删除失败（索引已清理）` : `已清理 ${ids.length} 张（含重复原文件）`);
    await refreshDedup();
  };
})();
