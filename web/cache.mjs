// Best-effort cache keyed by archive UUID and size. HTTP remains the fallback.
export class BrowserCache {
  constructor(prefix) {
    this.prefix = prefix; this.writes = 0;
    this.db = new Promise(resolve => {
      try {
        if (typeof indexedDB === 'undefined') { resolve(null); return; }
        const req = indexedDB.open('offline-wikipedia-cache', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('items', {keyPath:'id'}).createIndex('time','time');
        req.onsuccess = () => resolve(req.result);
        req.onerror = req.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async get(key) {
    const db = await this.db;
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const r = db.transaction('items').objectStore('items').get(this.prefix + key);
        r.onsuccess = () => resolve(r.result?.value ?? null);
        r.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async put(key, value, size) {
    if (size > 4 * 1024 * 1024) return;
    const db = await this.db;
    if (!db) return;
    try {
      const tx = db.transaction('items','readwrite');
      tx.objectStore('items').put({id:this.prefix + key, value, size, time:Date.now()});
      tx.oncomplete = () => { if (++this.writes % 16 === 0) this.trim(db); };
      tx.onerror = () => {};
    } catch { /* Quota or private browsing restrictions. */ }
  }
  trim(db) {
    try {
      const tx = db.transaction('items','readwrite'), store = tx.objectStore('items');
      const rows = [], req = store.index('time').openCursor();
      let total = 0;
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) { rows.push([cursor.primaryKey,cursor.value.size]); total += cursor.value.size; cursor.continue(); }
        else for (const [id,size] of rows) {
          if (total <= 48 * 1024 * 1024) break;
          store.delete(id); total -= size;
        }
      };
      tx.onerror = () => {};
    } catch { /* Cache maintenance is optional. */ }
  }
}
