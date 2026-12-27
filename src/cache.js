/* IndexedDB 译文缓存：按 通道+模型+目标语言+原文 命中，减少重复请求与费用。 */

const DB_NAME = 'imt-cache';
const STORE = 'tr';
const DB_VERSION = 2;
const META = 'meta';
const SUMMARY = 'summary';
const rowBytes = row => (row.v || '').length * 2 + 40;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'k' });
        os.createIndex('t', 't');
      }
      // Existing v1 users pay for one scan during upgrade. Schema changes and
      // the initial totals commit together, even if the worker is interrupted.
      const meta = db.createObjectStore(META);
      const summary = {count: 0, bytes: 0};
      const request = req.transaction.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { meta.put(summary, SUMMARY); return; }
        summary.count++;
        summary.bytes += rowBytes(cursor.value);
        cursor.continue();
      };
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function tx(mode, fn, stores = [STORE]) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        let out;
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
        out = fn(t.objectStore(stores[0]), t);
      })
  );
}

export function hashText(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + '.' + str.length.toString(36);
}

export function cacheKey({ provider, model, target, text }) {
  return [provider, model || '-', target, hashText(text)].join('|');
}

export async function getMany(keys) {
  if (!keys.length) return new Map();
  const found = new Map();
  await tx('readonly', (store) => {
    for (const k of new Set(keys)) {
      const req = store.get(k);
      req.onsuccess = () => {
        const row = req.result;
        if (row && typeof row.v === 'string') found.set(k, row.v);
      };
    }
  });
  return found;
}

export async function setMany(rows) {
  if (!rows.length) return;
  const now = Date.now();
  const unique = new Map(rows.map(row => [row.k, row]));
  await tx('readwrite', (store, t) => {
    const meta = t.objectStore(META);
    const read = meta.get(SUMMARY);
    read.onsuccess = () => {
      const totals = read.result;
      let remaining = unique.size;
      for (const row of unique.values()) {
        const previous = store.get(row.k);
        previous.onsuccess = () => {
          if (previous.result) totals.bytes -= rowBytes(previous.result);
          else totals.count++;
          totals.bytes += rowBytes(row);
          store.put({ k: row.k, v: row.v, t: now });
          if (--remaining === 0) meta.put(totals, SUMMARY);
        };
      }
    };
  }, [STORE, META]);
}

export async function stats() {
  const request = await tx('readonly', meta => meta.get(SUMMARY), [META]);
  return request.result;
}

export async function clearAll() {
  await tx('readwrite', (store, t) => {
    store.clear();
    t.objectStore(META).put({count: 0, bytes: 0}, SUMMARY);
  }, [STORE, META]);
}

export async function prune(max = 30000) {
  let removed = 0;
  await tx('readwrite', (store, t) => {
    const meta = t.objectStore(META);
    const read = meta.get(SUMMARY);
    read.onsuccess = () => {
      const totals = read.result;
      if (totals.count <= max) return;
      const target = Math.floor(max * 0.8);
      const req = store.index('t').openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || totals.count <= target) {
          meta.put(totals, SUMMARY);
          return;
        }
        totals.count--;
        totals.bytes -= rowBytes(cursor.value);
        cursor.delete();
        removed++;
        cursor.continue();
      };
    };
  }, [STORE, META]);
  return removed;
}
