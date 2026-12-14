/**
 * 폰 내부 IndexedDB 스캔 보관함 (보정본 + 재편집용 원본 프레임 JPEG 0.92 보관)
 * 사진은 폰 밖으로 나가지 않으며 삭제/비우기 시 원본도 함께 제거된다.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'docscan-standalone-scans';
  const STORE_NAME = 'pages';
  const DB_VERSION = 1;

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function addPage(blob, meta) {
    const db = await openDb();
    const now = Date.now();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const item = {
        blob,
        rawBlob: (meta && meta.rawBlob) || null,
        corners: (meta && meta.corners) || null,
        rotation: (meta && meta.rotation) || 0,
        width: (meta && meta.width) || 0,
        height: (meta && meta.height) || 0,
        mode: (meta && meta.mode) || 'document',
        order: (meta && typeof meta.order === 'number') ? meta.order : now,
        createdAt: now,
      };
      const req = tx.objectStore(STORE_NAME).add(item);
      req.onsuccess = () => resolve({ ...item, id: req.result });
      req.onerror = () => reject(req.error);
    });
  }

  async function updatePage(record) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const clean = {
        id: record.id,
        blob: record.blob,
        rawBlob: record.rawBlob || null,
        corners: record.corners || null,
        rotation: record.rotation || 0,
        width: record.width || 0,
        height: record.height || 0,
        mode: record.mode || 'document',
        order: typeof record.order === 'number' ? record.order : record.id,
        createdAt: record.createdAt || Date.now(),
      };
      const req = tx.objectStore(STORE_NAME).put(clean);
      req.onsuccess = () => resolve(clean);
      req.onerror = () => reject(req.error);
    });
  }

  async function listPages() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const arr = req.result || [];
        arr.sort((a, b) => {
          const oa = typeof a.order === 'number' ? a.order : a.id;
          const ob = typeof b.order === 'number' ? b.order : b.id;
          return oa - ob || a.id - b.id;
        });
        resolve(arr);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function deletePage(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function clearPages() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  global.DocScanStore = {
    addPage,
    updatePage,
    listPages,
    deletePage,
    clearPages,
  };
})(window);
