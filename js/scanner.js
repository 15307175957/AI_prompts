// scanner.js — 文件夹递归扫描 + canvas 缩略图 + 增量去重
(function () {
  'use strict';

  const THUMB_MAX = 400; // 最大缩略图边长
  const WORKER_COUNT = 1; // 串行处理避免内存峰值

  /** 生成唯一 ID: fileName + fileSize + lastModified 的哈希 */
  function makeId(file) {
    const str = `${file.name}|${file.size}|${file.lastModified}`;
    // 简单的 DJB2 哈希
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
  }

  /** 生成 WebP 缩略图 Blob */
  async function createThumb(blob, max) {
    try {
      const bitmap = await createImageBitmap(blob);
      let w = bitmap.width, h = bitmap.height;
      if (w > max || h > max) {
        const ratio = Math.min(max / w, max / h);
        w = Math.round(w * ratio);
        h = Math.round(h * ratio);
      }
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close();
      return c.convertToBlob({ type: 'image/webp', quality: 0.82 });
    } catch (_) {
      return null;
    }
  }

  /** 递归扫描目录句柄 */
  async function* walkDir(handle, relPath, dirHandleKey) {
    for await (const [name, child] of handle.entries()) {
      const p = relPath ? `${relPath}/${name}` : name;
      if (child.kind === 'file' && name.toLowerCase().endsWith('.png')) {
        yield { file: child, relPath: p, rootName: dirHandleKey };
      } else if (child.kind === 'directory') {
        yield* walkDir(child, p, dirHandleKey);
      }
    }
  }

  /**
   * 从 images 根目录扫描：每个顶层子文件夹作为独立 rootName（与预扫描数据规则一致），
   * 散落在根目录的 PNG 归入 '_root'。
   */
  async function* walkRoot(rootHandle) {
    for await (const [name, child] of rootHandle.entries()) {
      if (child.kind === 'directory') {
        yield* walkDir(child, '', name);
      } else if (child.kind === 'file' && name.toLowerCase().endsWith('.png')) {
        yield { file: child, relPath: name, rootName: '_root' };
      }
    }
  }

  /** 主入口：扫描目录句柄（rootMode=true 时按 images 根目录规则拆分 rootName） */
  async function scanDirectory(dirHandle, onProgress, dirHandleKey, rootMode = false) {
    dirHandleKey = dirHandleKey || dirHandle.name;
    const db = window.DB;
    const existing = await db.allImages();
    const existingPaths = new Map(existing.map(r => [`${r.rootName}|${r.relPath}`, true]));

    // 请求持久化权限
    const opts = { mode: 'readwrite' };
    const permission = await dirHandle.requestPermission(opts);
    if (permission !== 'granted') {
      alert('需要读写权限才能将修改后的提示词写回磁盘。');
    }

    let total = 0, imported = 0, skipped = 0, noMeta = 0;
    // 由于无法快速获取递归总数，我们采用实时增长模式
    const stats = { total: 0, imported: 0, skipped: 0, noMeta: 0 };
    onProgress({ ...stats });

    const walker = rootMode ? walkRoot(dirHandle) : walkDir(dirHandle, '', dirHandleKey);

    try {
      for await (const entry of walker) {
        stats.total++;
        const id = makeId(entry.file);
        const key = `${entry.rootName}|${entry.relPath}`;
        if (existingPaths.has(key)) {
          stats.skipped++;
          continue;
        }
        const file = entry.file;
        const thumb = await createThumb(file, THUMB_MAX);
        const meta = await window.PNGMeta.extract(file);

        const rec = {
          id,
          fileName: entry.file.name,
          relPath: entry.relPath,
          rootName: entry.rootName,
          width: meta.width,
          height: meta.height,
          prompt: meta.positive,
          negativePrompt: meta.negative,
          model: meta.model,
          manualPrefix: meta.manualPrefix || '',
          aiDescription: meta.aiDescription || '',
          workflowRaw: meta.workflowRaw,
          favorite: false,
          stars: 0,
          tags: [],
          note: '',
          hasMeta: meta.hasMeta,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };

        if (!meta.hasMeta) stats.noMeta++;
        if (!meta.positive && !meta.hasMeta) {
          // 允许没有提示词的图片入库，但稍后可以手动补录
        }

        await db.putImage(rec);
        if (thumb) await db.putThumb(id, thumb);
        stats.imported++;
        if (stats.imported % 5 === 0) onProgress({ ...stats });
      }
    } catch (err) {
      console.error('Scan error:', err);
    }
    onProgress({ ...stats, done: true });
    await db.putHandle(dirHandleKey, dirHandle);
    return stats;
  }

  /** 上传文件列表（Input.files） */
  async function uploadFiles(files, onProgress) {
    const db = window.DB;
    const existing = await db.allImages();
    const existingPaths = new Map(existing.map(r => [`${r.rootName}|${r.relPath}`, true]));
    const stats = { total: files.length, imported: 0, skipped: 0, noMeta: 0 };

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const id = makeId(file);
      const key = `upload|${file.name}`;
      if (existingPaths.has(key)) {
        stats.skipped++;
        continue;
      }
      const thumb = await createThumb(file, THUMB_MAX);
      const meta = await window.PNGMeta.extract(file);
      const rec = {
        id,
        fileName: file.name,
        relPath: file.name,
        rootName: 'upload',
        width: meta.width,
        height: meta.height,
        prompt: meta.positive,
        negativePrompt: meta.negative,
        model: meta.model,
        manualPrefix: meta.manualPrefix || '',
        aiDescription: meta.aiDescription || '',
        workflowRaw: meta.workflowRaw,
        favorite: false,
        stars: 0,
        tags: [],
        note: '',
        hasMeta: meta.hasMeta,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (!meta.hasMeta) stats.noMeta++;
      await db.putImage(rec);
      if (thumb) await db.putThumb(id, thumb);
      stats.imported++;
      if (i % 3 === 0) onProgress({ ...stats });
    }
    onProgress({ ...stats, done: true });
    return stats;
  }

  /**
   * 全量核对同步：新增 / 原地修改 / 移动改名 / 已删除 四种差异一次性同步。
   * - 移动或改名：内容身份相同（fileName|size|lastModified 哈希一致）→ 仅更新记录路径，用户标签备注保留
   * - 原地修改：路径相同但 size/mtime 变化 → 重提取元数据 + 重生成缩略图，记录 id 保持稳定
   * - 已删除：库内有记录但磁盘无此文件 → 移除索引与缩略图
   * 返回 stats { total, added, updated, moved, removed, unchanged }
   */
  async function syncDirectory(dirHandle, onProgress) {
    const db = window.DB;
    await dirHandle.requestPermission({ mode: 'readwrite' });
    const all = await db.allImages();
    const libRecords = all.filter(r => r.rootName !== 'upload');

    // ---- Pass A：枚举磁盘文件（元数据级，不读内容）----
    onProgress({ text: '正在枚举磁盘文件…' });
    const diskEntries = []; // { file, relPath, rootName, id, size, mtime }
    let n = 0;
    for await (const entry of walkRoot(dirHandle)) {
      try {
        const file = await entry.file.getFile();
        diskEntries.push({
          file,
          relPath: entry.relPath,
          rootName: entry.rootName,
          id: makeId(file),
          size: file.size,
          mtime: file.lastModified,
        });
      } catch (_) { /* 文件瞬时不可读则跳过 */ }
      if (++n % 1000 === 0) {
        onProgress({ text: `已枚举 ${n} 个文件…` });
        await new Promise(r => setTimeout(r, 0));
      }
    }
    const diskKeys = new Set(diskEntries.map(e => `${e.rootName}|${e.relPath}`));

    const stats = { total: diskEntries.length, added: 0, updated: 0, moved: 0, removed: 0, unchanged: 0 };
    const byPath = new Map(libRecords.map(r => [`${r.rootName}|${r.relPath}`, r]));
    const claimedIds = new Set();

    // ---- Pass B：处理 新增 / 移动 / 修改 ----
    let done = 0;
    for (const de of diskEntries) {
      const key = `${de.rootName}|${de.relPath}`;
      const existing = byPath.get(key);

      if (existing) {
        // 路径已存在：检测原地修改（旧记录无 size 字段则顺带补章，不重提取）
        if (existing.size == null || existing.mtime == null) {
          existing.size = de.size;
          existing.mtime = de.mtime;
          await db.putImage(existing);
          stats.unchanged++;
        } else if (existing.size === de.size && existing.mtime === de.mtime) {
          stats.unchanged++;
        } else {
          // 内容被修改：重提取元数据 + 缩略图，保留记录 id 与用户数据
          const meta = await window.PNGMeta.extract(de.file);
          const thumb = await createThumb(de.file, THUMB_MAX);
          Object.assign(existing, {
            fileName: de.file.name,
            width: meta.width,
            height: meta.height,
            prompt: meta.positive,
            negativePrompt: meta.negative,
            model: meta.model,
            manualPrefix: meta.manualPrefix || '',
            aiDescription: meta.aiDescription || '',
            workflowRaw: meta.workflowRaw,
            hasMeta: meta.hasMeta,
            size: de.size,
            mtime: de.mtime,
            updatedAt: Date.now(),
          });
          await db.putImage(existing);
          if (thumb) await db.putThumb(existing.id, thumb);
          stats.updated++;
        }
      } else {
        // 新路径：先判断是否为「移动/改名」（同 id 记录的老路径已不在磁盘）
        const mover = libRecords.find(r =>
          r.id === de.id &&
          !claimedIds.has(r.id) &&
          !diskKeys.has(`${r.rootName}|${r.relPath}`));
        if (mover) {
          mover.rootName = de.rootName;
          mover.relPath = de.relPath;
          mover.fileName = de.file.name;
          mover.size = de.size;
          mover.mtime = de.mtime;
          mover.updatedAt = Date.now();
          await db.putImage(mover);
          claimedIds.add(de.id);
          stats.moved++;
        } else {
          // 全新文件
          const meta = await window.PNGMeta.extract(de.file);
          const thumb = await createThumb(de.file, THUMB_MAX);
          const rec = {
            id: de.id,
            fileName: de.file.name,
            relPath: de.relPath,
            rootName: de.rootName,
            width: meta.width,
            height: meta.height,
            prompt: meta.positive,
            negativePrompt: meta.negative,
            model: meta.model,
            manualPrefix: meta.manualPrefix || '',
            aiDescription: meta.aiDescription || '',
            workflowRaw: meta.workflowRaw,
            tags: [],
            note: '',
            hasMeta: meta.hasMeta,
            size: de.size,
            mtime: de.mtime,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await db.putImage(rec);
          if (thumb) await db.putThumb(rec.id, thumb);
          stats.added++;
        }
      }

      if (++done % 20 === 0 || done === diskEntries.length) {
        onProgress({
          text: `同步中 ${done}/${diskEntries.length} · 新增${stats.added} 更新${stats.updated} 移动${stats.moved}`,
          pct: Math.round(done / diskEntries.length * 100),
        });
        await new Promise(r => setTimeout(r, 0));
      }
    }

    // ---- Pass C：移除磁盘上已不存在的记录 ----
    const ghosts = libRecords.filter(r => {
      const key = `${r.rootName}|${r.relPath}`;
      return !diskKeys.has(key) && !claimedIds.has(r.id);
    });
    if (ghosts.length > 0) {
      onProgress({ text: `清理失效记录 ${ghosts.length} 条…` });
      let g = 0;
      for (const rec of ghosts) {
        await db.deleteImage(rec.id);
        try { await db.deleteThumb(rec.id); } catch(_) {}
        if (++g % 200 === 0) {
          onProgress({ text: `清理失效记录 ${g}/${ghosts.length}…` });
          await new Promise(r => setTimeout(r, 0));
        }
      }
      stats.removed = ghosts.length;
    }

    onProgress({ done: true });
    return stats;
  }

  window.Scanner = { scanDirectory, uploadFiles, createThumb, makeId, walkRoot, syncDirectory };
})();
