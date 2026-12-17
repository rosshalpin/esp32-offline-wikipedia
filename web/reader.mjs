import { decompress } from './fzstd.mjs';

const utf8 = new TextDecoder();
const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u64 = (v, p) => {
  const n = v.getBigUint64(p, true);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Offset exceeds JavaScript precision');
  return Number(n);
};
const zero = (b, p) => {
  const end = b.indexOf(0, p);
  if (end < 0) throw Error('Unterminated ZIM string');
  return [utf8.decode(b.subarray(p, end)), end + 1];
};
const compare = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};
const encoder = new TextEncoder();
const hex = b => Array.from(b, n => n.toString(16).padStart(2,'0')).join('');
// Best-effort cache keyed by archive UUID and size. HTTP remains the fallback.
class BrowserCache {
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
function shardKey(s) {
  let h = 2166136261;
  for (const b of encoder.encode(s)) h = Math.imul(h ^ b, 16777619) >>> 0;
  return (h & 255).toString(16).padStart(2,'0');
}
// make-index.mjs can replace this line with an archive-specific sparse index.
const EMBEDDED_INDEX = null;

export class ZimReader {
  constructor(url) {
    this.url = url; this.blocks = new Map(); this.pendingBlocks = new Map(); this.pages = new Map();
    this.directoryPages = new Map(); this.bounds = new Map(); this.lookups = new Map();
    this.catalogCache = new Map();
    this.articles = new Map();
    this.articleBytes = 0;
  }
  async read(start, length) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start + length > this.size && this.size !== undefined) throw Error('Invalid byte range');
    if (!length) return new Uint8Array();
    const r = await fetch(this.url, { headers: { Range: `bytes=${start}-${start + length - 1}` }, cache: 'no-store' });
    if (r.status !== 206 || !r.headers.get('Content-Range')?.startsWith(`bytes ${start}-${start + length - 1}/`)) {
      await r.body?.cancel();
      throw Error('Server must support HTTP byte ranges');
    }
    const b = new Uint8Array(await r.arrayBuffer());
    if (b.length !== length) throw Error('Short range read');
    return b;
  }
  async init() {
    const r = await fetch(this.url, {headers: {Range: 'bytes=0-79'}, cache: 'no-store'});
    const match = /^bytes 0-79\/(\d+)$/.exec(r.headers.get('Content-Range') || '');
    if (r.status !== 206 || !match) { await r.body?.cancel(); throw Error('Invalid ZIM range response'); }
    this.size = Number(match[1]);
    const h = view(new Uint8Array(await r.arrayBuffer()));
    if (h.getUint32(0, true) !== 0x044d495a) throw Error('Not a ZIM archive');
    this.major = h.getUint16(4, true);
    if (this.major !== 5 && this.major !== 6) throw Error('Unsupported ZIM version ' + this.major);
    this.entries = h.getUint32(24, true);
    this.clusters = h.getUint32(28, true);
    this.urls = u64(h, 32);
    this.clusterPtrs = u64(h, 48);
    this.mimePos = u64(h, 56);
    this.main = h.getUint32(64, true);
    this.checksum = u64(h, 72);
    const uuid = Array.from(new Uint8Array(h.buffer, h.byteOffset + 8, 16),
      b => b.toString(16).padStart(2, '0')).join('');
    this.diskCache = new BrowserCache(uuid + ':' + this.size + ':');
    this.sparse = EMBEDDED_INDEX?.uuid === uuid && EMBEDDED_INDEX?.size === this.size
      ? EMBEDDED_INDEX : null;
    for (let length = 4096;; length *= 2) {
      const mb = await this.read(this.mimePos, Math.min(length, this.size - this.mimePos));
      const mimes = []; let p = 0;
      while (p < mb.length && mb[p]) {
        const end = mb.indexOf(0,p);
        if (end < 0) break;
        mimes.push(utf8.decode(mb.subarray(p,end))); p = end + 1;
      }
      if (p < mb.length && mb[p] === 0) { this.mimes = mimes; break; }
      if (length >= 65536) throw Error('Invalid MIME table');
    }
    // The catalog is optional. Older firmware and cards use direct ZIM lookup.
    try {
      const r = await fetch('/catalog/info.json', {cache:'no-store'});
      const info = r.ok ? await r.json() : null;
      if (info?.version === 1 && info.size === this.size && info.uuid === uuid) this.catalog = info;
    } catch { /* Continue without a catalog. */ }
    return this;
  }
  async catalogFile(name) {
    let p = this.catalogCache.get(name);
    if (!p) {
      p = (async () => {
        const cacheKey = (this.catalog?.pages ? 'paged1:' : 'catalog:') + name;
        const cached = await this.diskCache?.get(cacheKey);
        if (typeof cached === 'string') return JSON.parse(cached);
        const r = await fetch('/catalog/' + name);
        if (!r.ok) throw Error('Catalog unavailable');
        const packed = new Uint8Array(await r.arrayBuffer());
        const text = packed[0] === 31 && packed[1] === 139
          ? await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
          : utf8.decode(packed);
        const data = JSON.parse(text);
        this.diskCache?.put(cacheKey, text, text.length * 2);
        return data;
      })();
      this.catalogCache.set(name, p);
      if (this.catalogCache.size > 32) this.catalogCache.delete(this.catalogCache.keys().next().value);
    }
    try { return await p; } catch (e) { this.catalogCache.delete(name); throw e; }
  }
  async pointer(table, index) {
    const pos = table + index * 8, page = Math.floor(pos / 4096) * 4096;
    // ZIM tables need not be aligned to our cache pages. Read pointers that
    // straddle a page boundary directly.
    if (pos - page + 8 > 4096) return u64(view(await this.read(pos, 8)), 0);
    let pending = this.pages.get(page);
    if (!pending) {
      pending = this.read(page, Math.min(4096, this.size - page));
      this.pages.set(page, pending);
      if (this.pages.size > 64) this.pages.delete(this.pages.keys().next().value);
    }
    let b;
    try { b = await pending; } catch (e) { this.pages.delete(page); throw e; }
    if (pos - page + 8 > b.length) throw Error('Invalid pointer');
    return u64(view(b), pos - page);
  }
  async directoryBytes(pos) {
    const pageSize = 16384, page = Math.floor(pos / pageSize) * pageSize;
    let pending = this.directoryPages.get(page);
    if (!pending) {
      pending = this.read(page, Math.min(pageSize, this.size - page));
      this.directoryPages.set(page, pending);
      if (this.directoryPages.size > 64) this.directoryPages.delete(this.directoryPages.keys().next().value);
    }
    let b;
    try { b = await pending; } catch (e) { this.directoryPages.delete(page); throw e; }
    b = b.subarray(pos - page);
    for (let n = 512; n <= 16384; n *= 2) {
      if (b.length < n && pos + n <= this.size) b = await this.read(pos, n);
      const start = view(b).getUint16(0, true) === 0xffff ? 12 : 16;
      const end = b.indexOf(0, start);
      if (end >= 0 && b.indexOf(0, end + 1) >= 0) return b;
    }
    throw Error('Directory entry too long');
  }
  async entry(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.entries) throw Error('Invalid entry index');
    return this.entryAt(await this.pointer(this.urls, index));
  }
  async entryAt(pos) {
    const b = await this.directoryBytes(pos);
    const v = view(b), mime = v.getUint16(0, true), ns = String.fromCharCode(b[3]);
    const redirect = mime === 0xffff;
    let url, title, next;
    [url, next] = zero(b, redirect ? 12 : 16);
    [title] = zero(b, next);
    return { ns, url, title: title || url, mime: this.mimes[mime] || 'application/octet-stream',
      redirect, target: redirect ? v.getUint32(8, true) : null,
      cluster: redirect ? null : v.getUint32(8, true), blob: redirect ? null : v.getUint32(12, true) };
  }
  async resolve(entry) {
    if (entry.lazy) {
      entry = await this.find(entry.ns, entry.url);
      if (!entry) throw Error('Entry not found');
    }
    for (let n = 0; entry.redirect && n < 16; n++) entry = await this.entry(entry.target);
    if (entry.redirect) throw Error('Redirect loop');
    return entry;
  }
  async lowerBound(key) {
    if (this.bounds.has(key)) return this.bounds.get(key);
    const wanted = encoder.encode(key);
    let lo = 0, hi = this.entries;
    if (this.sparse) {
      const keys = this.sparse.keys;
      let a = 0, b = keys.length;
      while (a < b) {
        const m = Math.floor((a + b) / 2);
        if (compare(encoder.encode(keys[m]), wanted) < 0) a = m + 1; else b = m;
      }
      lo = a ? (a - 1) * this.sparse.stride : 0;
      hi = Math.min(this.entries, a * this.sparse.stride);
    }
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const pos = await this.pointer(this.urls, mid);
      const b = await this.directoryBytes(pos);
      const urlStart = view(b).getUint16(0, true) === 0xffff ? 12 : 16;
      const end = b.indexOf(0, urlStart);
      if (end < 0) throw Error('Entry URL too long');
      const name = new Uint8Array(1 + end - urlStart);
      name[0] = b[3]; name.set(b.subarray(urlStart, end), 1);
      if (compare(name, wanted) < 0) lo = mid + 1; else hi = mid;
    }
    this.bounds.set(key, lo);
    if (this.bounds.size > 256) this.bounds.delete(this.bounds.keys().next().value);
    return lo;
  }
  async find(ns, url) {
    const key = ns + url;
    if (!this.lookups.has(key)) {
      const lookup = (async () => {
        if (this.catalog) try {
          const rows = await this.catalogFile('h' + shardKey(key) + '.json');
          const r = rows.find(row => row[0] === ns && row[1] === url);
          return r ? {ns:r[0],url:r[1],title:r[2],mime:r[3],cluster:r[4],blob:r[5],redirect:false} : null;
        } catch { /* Use the archive directory if a catalog file cannot be decoded. */ }
        const i = await this.lowerBound(key);
        if (i >= this.entries) return null;
        const e = await this.entry(i);
        return e.ns === ns && e.url === url ? e : null;
      })();
      this.lookups.set(key, lookup);
      if (this.lookups.size > 512) this.lookups.delete(this.lookups.keys().next().value);
    }
    try { return await this.lookups.get(key); }
    catch (e) { this.lookups.delete(key); throw e; }
  }
  async prefix(ns, prefix, limit = 30) {
    if (this.catalog && prefix) {
      const key = hex(encoder.encode(ns + prefix).subarray(0,2));
      const pages = this.catalog.pages?.[key];
      if (pages && limit <= 30) {
        const wanted = encoder.encode(prefix);
        const page = pages.find(([end]) => compare(encoder.encode(end),wanted)>=0);
        if (!page) return [];
        try {
          const rows = await this.catalogFile(page[1]);
          const found = [];
          for (const [url,title,cluster,blob,mime] of rows) {
            if (!url.startsWith(prefix)) continue;
            const e = {ns,url,title:title||url,cluster,blob,mime:mime||'text/html',redirect:false};
            this.lookups.set(ns+url,Promise.resolve(e));
            if (this.lookups.size>512) this.lookups.delete(this.lookups.keys().next().value);
            found.push(e);
            if (found.length>=limit) break;
          }
          return found;
        } catch { /* Older prefix files remain available. */ }
      }
      let rows;
      try { rows = await this.catalogFile('p' + key + '.json'); }
      catch { rows = null; }
      if (rows) {
        const matches = [];
        for (const [url,title] of rows) {
          if (url.startsWith(prefix)) matches.push({ns,url,title,lazy:true});
          if (matches.length >= limit) break;
        }
        return matches;
      }
    }
    const i = await this.lowerBound(ns + prefix), found = [];
    for (let j = i; j < this.entries && found.length < limit; j++) {
      const e = await this.entry(j);
      if (e.ns !== ns || !e.url.startsWith(prefix)) break;
      found.push(e);
    }
    return found;
  }
  async cluster(index) {
    if (index >= this.clusters) throw Error('Invalid cluster');
    if (this.blocks.has(index)) {
      const b = this.blocks.get(index); this.blocks.delete(index); this.blocks.set(index, b); return b;
    }
    if (this.pendingBlocks.has(index)) return this.pendingBlocks.get(index);
    const pending = this.loadCluster(index);
    this.pendingBlocks.set(index, pending);
    try { return await pending; } finally { this.pendingBlocks.delete(index); }
  }
  async loadCluster(index) {
    let raw = await this.diskCache?.get('cluster:' + index);
    if (!(raw instanceof Uint8Array)) {
      const start = await this.pointer(this.clusterPtrs, index);
      const end = index + 1 < this.clusters ? await this.pointer(this.clusterPtrs, index + 1)
        : Math.min(...[this.urls, this.clusterPtrs, this.checksum, this.size].filter(p => p > start));
      if (end <= start || end - start > 128 * 1024 * 1024) throw Error('Invalid cluster size');
      raw = await this.read(start, end - start);
      this.diskCache?.put('cluster:' + index, raw, raw.byteLength);
    }
    const info = raw[0], compression = info & 15, width = info & 16 ? 8 : 4;
    let data;
    if (compression === 5) data = await this.decode(raw.subarray(1));
    else if (compression === 0 || compression === 1) data = raw.subarray(1);
    else throw Error('Unsupported cluster compression ' + compression + ' (XZ needs a separate decoder)');
    const result = {data, width, v: view(data)};
    this.blocks.set(index, result);
    while (this.blocks.size > 6 ||
      [...this.blocks.values()].reduce((n, b) => n + b.data.byteLength, 0) > 32 * 1024 * 1024 && this.blocks.size > 1)
      this.blocks.delete(this.blocks.keys().next().value);
    return result;
  }
  async decode(bytes) {
    // Keep decompression off the rendering thread where module workers work.
    if (typeof document === 'undefined' || typeof Worker === 'undefined' || this.workerFailed)
      return decompress(bytes);
    try {
      if (!this.worker) {
        this.worker = new Worker(import.meta.url, {type:'module'});
        this.jobs = new Map(); this.jobId = 0;
        this.worker.onmessage = ({data}) => {
          const job = this.jobs.get(data.id);
          if (!job) return;
          this.jobs.delete(data.id);
          if (data.error) job.reject(Error(data.error)); else job.resolve(data.bytes);
        };
        this.worker.onerror = () => {
          this.workerFailed = true;
          this.worker.terminate();
          for (const job of this.jobs.values()) job.reject(Error('Decoder worker failed'));
          this.jobs.clear();
        };
      }
      return await new Promise((resolve,reject) => {
        const id = ++this.jobId;
        this.jobs.set(id,{resolve,reject});
        this.worker.postMessage({id, bytes});
      });
    } catch {
      this.workerFailed = true;
      this.worker?.terminate();
      return decompress(bytes);
    }
  }
  // Keep article HTML separate from image clusters. Copy just the article
  // so a small page cannot pin the entire decompressed cluster in memory.
  async article(entry) {
    const key = 'html:' + entry.ns + '/' + entry.url;
    const hit = this.articles.get(key);
    if (hit) {
      this.articles.delete(key);
      this.articles.set(key,hit);
      return {...hit,source:'memory'};
    }
    let item = await this.diskCache?.get(key);
    let source = 'storage';
    if (!(item?.bytes instanceof Uint8Array) || !item.entry?.mime?.includes('html')) {
      const content = await this.content(entry);
      if (!content.entry.mime.includes('html')) throw Error('This entry is not an HTML article');
      item = {entry:content.entry,bytes:new Uint8Array(content.bytes)};
      source = 'archive';
      this.diskCache?.put(key,item,item.bytes.length);
    }
    if (!this.articles.has(key)) {
      this.articles.set(key,item);
      this.articleBytes += item.bytes.length;
      while (this.articleBytes > 8*1024*1024 || this.articles.size > 24) {
        const oldest = this.articles.keys().next().value;
        this.articleBytes -= this.articles.get(oldest).bytes.length;
        this.articles.delete(oldest);
      }
    }
    return {...item,source};
  }
  async content(entry) {
    entry = await this.resolve(entry);
    // A raw cluster's offsets are readable without fetching the other images.
    if (entry.mime.startsWith('image/') && !this.blocks.has(entry.cluster) &&
        entry.cluster + 1 < this.clusters && entry.blob < 250) {
      const start = await this.pointer(this.clusterPtrs,entry.cluster);
      const end = await this.pointer(this.clusterPtrs,entry.cluster+1);
      if (end-start > 131072) {
        const header = await this.read(start,1+(entry.blob+2)*8);
        if ((header[0]&15) <= 1) {
          const v = view(header.subarray(1)), width = header[0]&16 ? 8 : 4;
          const offset = i => width === 8 ? u64(v,i*8) : v.getUint32(i*4,true);
          const a = offset(entry.blob), b = offset(entry.blob+1);
          if ((entry.blob+2)*width <= offset(0) && a >= offset(0) && b >= a && start+1+b <= end)
            return {entry,bytes:await this.read(start+1+a,b-a)};
        }
      }
    }
    const {data, width, v} = await this.cluster(entry.cluster);
    const offset = p => width === 8 ? u64(v, p) : v.getUint32(p, true);
    const tableEnd = offset(0);
    if ((entry.blob + 2) * width > tableEnd) throw Error('Invalid blob index');
    const a = offset(entry.blob * width), b = offset((entry.blob + 1) * width);
    if (a < tableEnd || b < a || b > data.length) throw Error('Invalid blob offsets');
    return {entry, bytes: data.subarray(a, b)};
  }
}

if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  globalThis.onmessage = ({data}) => {
    try {
      const bytes = decompress(data.bytes);
      globalThis.postMessage({id:data.id,bytes}, [bytes.buffer]);
    } catch (e) { globalThis.postMessage({id:data.id,error:String(e)}); }
  };
}
