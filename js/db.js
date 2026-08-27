// db.js — IndexedDB 薄封装
// stores:
//   images  { id, fileName, relPath, rootName, width, height, prompt, negativePrompt,
//             model, workflowRaw, favorite, stars, tags[], note, hasMeta, createdAt, updatedAt }
//   thumbs  { id, blob }            缩略图二进制
//   handles { name, handle }        FileSystemDirectoryHandle 持久化
//   settings{ key, value }
(function () {
  'use strict';

  const DB_NAME = 'case-library';
  const DB_VERSION = 1;
  let _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('images')) {
          const s = db.createObjectStore('images', { keyPath: 'id' });
          s.createIndex('createdAt', 'createdAt');
        }
        if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
        if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
      };
      req.onsuccess = () => { _db = req.result; resolve(_db); };
      req.onerror = () => reject(req.error);
    });
  }

  function tx(store, mode, fn) {
    return open().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    }));
  }

  window.DB = {
    // ---- images ----
    allImages() { return tx('images', 'readonly', s => s.getAll()); },
    getImage(id) { return tx('images', 'readonly', s => s.get(id)); },
    putImage(rec) { return tx('images', 'readwrite', s => s.put(rec)); },
    deleteImage(id) { return tx('images', 'readwrite', s => s.delete(id)); },

    /**
     * 批量写入：每 chunkSize 条一个事务，事务间让出主线程。
     * onProgress(done, total) 回调进度。比逐条 putImage 快一个数量级。
     */
    putImages(records, onProgress, chunkSize = 1000) {
      return open().then(db => new Promise((resolve, reject) => {
        let i = 0;
        const total = records.length;
        if (total === 0) { resolve(0); return; }
        function nextChunk() {
          if (i >= total) { resolve(total); return; }
          let t;
          try {
            t = db.transaction('images', 'readwrite');
            const store = t.objectStore('images');
            const end = Math.min(i + chunkSize, total);
            for (; i < end; i++) store.put(records[i]);
          } catch (err) { reject(err); return; }
          t.oncomplete = () => {
            if (onProgress) onProgress(i, total);
            setTimeout(nextChunk, 0); // 让出主线程，保持 UI 可响应
          };
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error);
        }
        nextChunk();
      }));
    },

    // ---- thumbs ----
    putThumb(id, blob) { return tx('thumbs', 'readwrite', s => s.put(blob, id)); },
    getThumb(id) { return tx('thumbs', 'readonly', s => s.get(id)); },
    deleteThumb(id) { return tx('thumbs', 'readwrite', s => s.delete(id)); },

    // ---- handles（目录句柄持久化）----
    putHandle(name, handle) { return tx('handles', 'readwrite', s => s.put(handle, name)); },
    getHandle(name) { return tx('handles', 'readonly', s => s.get(name)); },
    deleteHandle(name) { return tx('handles', 'readwrite', s => s.delete(name)); },

    // ---- settings ----
    setSetting(key, value) { return tx('settings', 'readwrite', s => s.put(value, key)); },
    getSetting(key) { return tx('settings', 'readonly', s => s.get(key)); },
  };
})();
