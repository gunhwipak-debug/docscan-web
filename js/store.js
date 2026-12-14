/**
 * 폰 내부 IndexedDB 스캔 보관함 (사진은 폰 밖으로 나가지 않음)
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
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const item = {
        blob,
        width: (meta && meta.width) || 0,
        height: (meta && meta.height) || 0,
        mode: (meta && meta.mode) || 'document',
        createdAt: Date.now(),
      };
      const req = tx.objectStore(STORE_NAME).add(item);
      req.onsuccess = () => resolve({ ...item, id: req.result });
      req.onerror = () => reject(req.error);
    });
  }

  async function listPages() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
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
    listPages,
    deletePage,
    clearPages,
  };
})(window);
