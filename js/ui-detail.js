// ui-detail.js — 详情弹窗：大图/编辑保存/复制/写回txt/workflow查看
(function () {
  'use strict';

  const mask = document.getElementById('detail-modal');
  const body = document.getElementById('detail-body');
  const closeBtn = document.getElementById('detail-close');

  let currentRec = null;
  const wfLoading = {}; // rootName -> Promise，避免重复注入
  const IMG_ROOT = 'E:\\Trae\\prompts_web\\images'; // 本地图片根目录（用于复制绝对路径）

  /** 复制图片在磁盘上的绝对路径 */
  function copyAbsPath(rec) {
    const abs = `${IMG_ROOT}\\${rec.rootName}\\${(rec.relPath || '').split('/').join('\\')}`;
    navigator.clipboard.writeText(abs).then(() => {
      window.UI?.toast('完整路径已复制，粘贴到资源管理器地址栏即可打开所在位置');
    });
    return abs;
  }

  /** 懒加载某文件夹的工作流数据 data-wf/<rootName>.js（script 注入，file:// 可用） */
  function ensureWfStore(rootName) {
    if (window.WF_STORE && window.WF_STORE[rootName]) return Promise.resolve(window.WF_STORE);
    if (wfLoading[rootName]) return wfLoading[rootName];
    wfLoading[rootName] = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = `./data-wf/${encodeURIComponent(rootName)}.js`;
      s.onload = () => resolve(window.WF_STORE);
      s.onerror = () => resolve(null); // 文件不存在 → 无工作流
      document.head.appendChild(s);
    });
    return wfLoading[rootName];
  }

  function open(id) {
    Store.refresh().then(async () => {
      currentRec = Store.getFiltered().find(c => c.id === id) || (await DB.getImage(id));
      if (!currentRec) return;
      render();
      mask.hidden = false;
      document.body.style.overflow = 'hidden';
    });
  }

  function close() {
    mask.hidden = true;
    document.body.style.overflow = '';
    currentRec = null;
    setNavVisible(false);
  }

  /** 上一个 / 下一个：基于当前筛选列表（与网格所见一致） */
  function navigate(delta) {
    if (!currentRec) return;
    const list = Store.getFiltered();
    const idx = list.findIndex(c => c.id === currentRec.id);
    if (idx === -1) return;
    const next = list[idx + delta];
    if (next) {
      currentRec = next;
      render();
    }
  }

  function updateNavState() {
    const box = body.parentElement;
    const prevBtn = box.querySelector('.detail-nav.prev');
    const nextBtn = box.querySelector('.detail-nav.next');
    if (!prevBtn || !nextBtn) return;
    const list = Store.getFiltered();
    const idx = list.findIndex(c => c.id === currentRec?.id);
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx === -1 || idx >= list.length - 1;
  }

  function setNavVisible(visible) {
    const box = body.parentElement;
    box.querySelectorAll('.detail-nav').forEach(b => { b.style.display = visible ? '' : 'none'; });
  }

  /** 在弹窗容器上挂左右箭头（只挂一次，跨渲染复用） */
  function ensureNavButtons() {
    const box = body.parentElement;
    if (box.querySelector('.detail-nav')) { updateNavState(); return; }
    const prev = document.createElement('button');
    prev.className = 'detail-nav prev';
    prev.title = '上一个 (←)';
    prev.innerHTML = '‹';
    prev.onclick = () => navigate(-1);
    const next = document.createElement('button');
    next.className = 'detail-nav next';
    next.title = '下一个 (→)';
    next.innerHTML = '›';
    next.onclick = () => navigate(1);
    box.append(prev, next);
    updateNavState();
  }

  async function render() {
    const rec = currentRec;
    const thumbBlob = await DB.getThumb(rec.id);
    const thumbUrl = thumbBlob ? URL.createObjectURL(thumbBlob) : (rec.thumb || rec.previewUrl || '');
    const fullImgUrl = rec.rootName === 'upload' ? thumbUrl : `./images/${rec.rootName}/${rec.relPath}`;

    let wfPretty = '';
    let wfNodes = [];
    // workflowRaw 为空时（全量预扫描模式），按文件夹懒加载工作流数据
    let wfSource = rec.workflowRaw || '';
    if (!wfSource && rec.rootName) {
      const store = await ensureWfStore(rec.rootName);
      const obj = store ? store[rec.rootName]?.[rec.id] : null;
      if (obj) wfSource = typeof obj === 'string' ? obj : JSON.stringify(obj);
    }
    try {
      const wfObj = JSON.parse(wfSource);
      const nodes = wfObj.nodes || wfObj;
      wfPretty = JSON.stringify(nodes, null, 2).slice(0, 120000);
    } catch (_) {
      wfPretty = wfSource || '';
    }

    body.innerHTML = `
      <div class="detail-media">
        <img src="${fullImgUrl}" id="detail-full-img" alt="${rec.fileName}" data-id="${rec.id}" style="cursor: zoom-in;" onerror="this.style.display='none'; this.parentElement.classList.add('no-img');" />
        <button class="detail-del-btn" id="detail-del" title="删除这张图片（含磁盘原文件）">${icon('trash', 14)} 删除</button>
      </div>
      <div class="detail-side">
        <h3 class="detail-title">${rec.fileName}</h3>
        <div class="detail-file">${rec.rootName}/${rec.relPath} · ${rec.width || '?'}×${rec.height || '?'}
          <button class="detail-loc-btn" id="detail-loc" title="复制完整路径，打开文件所在位置">${icon('folder', 12)}</button>
        </div>

        <div class="detail-section">
          <label>正向提示词 (POSITIVE — 拼接后)</label>
          <textarea class="prompt-editor" id="detail-prompt">${rec.prompt || ''}</textarea>
        </div>

        <div class="detail-row" style="margin-bottom: 14px;">
          <button class="act-btn accent" id="detail-copy" style="flex: 1;">${icon('copy', 13)} 复制正向提示词</button>
          <button class="act-btn" id="detail-save" style="flex: 1;">${icon('save', 13)} 保存修改</button>
          <button class="act-btn" id="detail-write-txt" style="flex: 1;">${icon('file-text', 13)} 写入同名 .txt</button>
        </div>

        <div class="detail-section">
          <label>标签 (逗号分隔)</label>
          <div class="tags-flex-row">
            <input class="tag-input" id="detail-tags" value="${(rec.tags || []).join(', ')}" placeholder="如: 风景, 竖版, AI绘" />
            <div class="existing-tags" id="detail-existing-tags"></div>
          </div>
        </div>
        
        <div class="detail-section">
          <label>备注</label>
          <textarea class="prompt-editor" id="detail-note" style="min-height: 60px; font-family: sans-serif;">${rec.note || ''}</textarea>
        </div>

        ${wfPretty ? `
        <details class="wf-details">
          <summary>查看完整 Workflow JSON</summary>
          <pre>${wfPretty}</pre>
        </details>
        ` : ''}
      </div>
    `;

    // 绑定事件
    document.getElementById('detail-copy').onclick = () => {
      navigator.clipboard.writeText(document.getElementById('detail-prompt').value)
        .then(() => window.UI?.toast('已复制提示词'));
    };

    // 现有标签快速选择
    const existingTags = Store.getAllTags();
    const tagsContainer = document.getElementById('detail-existing-tags');
    if (tagsContainer && existingTags.length > 0) {
      const currentTags = rec.tags || [];
      tagsContainer.innerHTML = existingTags.map(t => {
        const active = currentTags.includes(t.name);
        return `<button class="tag-chip${active ? ' active' : ''}" data-tag="${t.name}">${t.name}</button>`;
      }).join('');
      tagsContainer.onclick = (e) => {
        const chip = e.target.closest('.tag-chip');
        if (!chip) return;
        const tagName = chip.dataset.tag;
        const input = document.getElementById('detail-tags');
        const current = input.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        if (current.includes(tagName)) {
          input.value = current.filter(t => t !== tagName).join(', ');
          chip.classList.remove('active');
        } else {
          current.push(tagName);
          input.value = current.join(', ');
          chip.classList.add('active');
        }
      };
    }

    document.getElementById('detail-save').onclick = async () => {
      const prompt = document.getElementById('detail-prompt').value;
      const note = document.getElementById('detail-note').value;
      const tags = document.getElementById('detail-tags').value.split(/[,，]/).map(t => t.trim()).filter(Boolean);
      await Store.updatePrompt(rec.id, prompt, note);
      await Store.updateTags(rec.id, tags);
      window.UI?.toast('已保存修改');
    };

    document.getElementById('detail-write-txt').onclick = async () => {
      // 由于安全限制，文件系统操作在纯前端无法直接写入任意位置，
      // 必须依托于已授权的目录句柄。
      // 此处仅将提示词复制到剪贴板，并提示用户。
      const prompt = document.getElementById('detail-prompt').value;
      await navigator.clipboard.writeText(prompt);
      window.UI?.toast('提示词已复制，请手动创建或粘贴到 .txt 文件（受浏览器安全限制，暂不支持自动写回同级目录）。');
    };

    document.getElementById('detail-full-img').onclick = () => {
      window.UI?.showLightbox(fullImgUrl, rec.id);
    };

    document.getElementById('detail-loc').onclick = () => copyAbsPath(rec);

    document.getElementById('detail-del').onclick = async () => {
      if (!confirm('确定删除这张图片？\n将同时删除磁盘原文件，不可恢复！')) return;
      const diskErr = await window.deleteCaseFully(rec.id);
      window.UI?.toast(diskErr ? `索引已删除，但原文件删除失败：${diskErr}` : '已删除（含磁盘原文件）');
      close();
    };

    ensureNavButtons();
    setNavVisible(true);
  }

  closeBtn.onclick = close;
  mask.onclick = (e) => {
    if (e.target === mask) close();
  };
  document.addEventListener('keydown', (e) => {
    if (mask.hidden) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') navigate(-1);
    else if (e.key === 'ArrowRight') navigate(1);
  });

  /** 打开视频提示词详情 */
  function openVideo(v) {
    const thumbUrl = v.previewUrl || '';

    body.innerHTML = `
      <div class="detail-media">
        <img src="${thumbUrl}" id="detail-full-img" alt="${v.title}" style="cursor: zoom-in;" />
      </div>
      <div class="detail-side">
        <h3 class="detail-title">${v.title}</h3>
        <div class="detail-file">${v.category} · ${v.duration || '15s'} · ${v.aspectRatio || '16:9'}</div>

        <div class="detail-section">
          <label>视频提示词 (PROMPT)</label>
          <textarea class="prompt-editor" id="detail-prompt" style="min-height: 200px;">${v.prompt || ''}</textarea>
        </div>

        <div class="detail-row" style="margin-bottom: 14px;">
          <button class="act-btn accent" id="detail-copy" style="flex: 1;">${icon('copy', 13)} 复制提示词</button>
        </div>

        ${v.negativePrompt ? `
        <div class="detail-section">
          <label>负面提示词</label>
          <textarea class="prompt-editor" id="detail-neg" style="min-height: 80px; font-size: 12px;">${v.negativePrompt}</textarea>
        </div>
        ` : ''}

        ${v.params ? `
        <div class="detail-section">
          <label>参数</label>
          <div style="font-size: 12px; color: var(--text-dim); padding: 8px; background: var(--bg); border-radius: 6px; font-family: var(--mono); white-space: pre-wrap;">${typeof v.params === 'string' ? v.params : JSON.stringify(v.params, null, 2)}</div>
        </div>
        ` : ''}
      </div>
    `;

    document.getElementById('detail-copy').onclick = () => {
      navigator.clipboard.writeText(document.getElementById('detail-prompt').value)
        .then(() => window.UI?.toast('已复制提示词'));
    };

    document.getElementById('detail-full-img').onclick = () => {
      window.UI?.showLightbox(thumbUrl);
    };

    setNavVisible(false); // 视频详情不显示切换箭头
    mask.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  window.Detail = { open, openVideo, close };
})();
