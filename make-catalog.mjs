import fs from 'node:fs';
import path from 'node:path';

const [archive, out] = process.argv.slice(2);
if (!archive || !out) {
  console.error('Usage: node make-catalog.mjs archive.zim output-directory');
  process.exit(1);
}
if (fs.existsSync(out) && fs.readdirSync(out).length) throw Error('Output directory must be empty');
fs.mkdirSync(out, {recursive:true});
const fd = fs.openSync(archive, 'r');
try {
  const size = fs.fstatSync(fd).size;
  function read(pos, len) {
    if (!Number.isSafeInteger(pos) || pos < 0 || pos + len > size) throw Error('Invalid ZIM offset');
    const b = Buffer.allocUnsafe(len);
    if (fs.readSync(fd, b, 0, len, pos) !== len) throw Error('Short read');
    return b;
  }
  const h = read(0, 80);
  if (h.readUInt32LE(0) !== 0x044d495a) throw Error('Not a ZIM archive');
  const count = h.readUInt32LE(24), table = Number(h.readBigUInt64LE(32));
  const mimePos = Number(h.readBigUInt64LE(56));
  const mimeBytes = read(mimePos, Math.min(65536, size - mimePos));
  const mimes = [];
  for (let p = 0; mimeBytes[p];) {
    const end = mimeBytes.indexOf(0, p);
    if (end < 0) throw Error('Invalid MIME table');
    mimes.push(mimeBytes.toString('utf8', p, end)); p = end + 1;
  }
  // Read directory entries in physical order to reduce random SD reads.
  const pointers = read(table, count * 8);
  const order = Array.from({length:count}, (_, i) => i);
  const pos = i => Number(pointers.readBigUInt64LE(i * 8));
  order.sort((a,b) => pos(a) - pos(b));
  const records = new Array(count);
  let pageStart = -1, page = null;
  const pageSize = 1024 * 1024;
  let scanned = 0;
  for (const i of order) {
    const p = pos(i), start = Math.floor(p / pageSize) * pageSize;
    if (start !== pageStart) {
      pageStart = start; page = read(start, Math.min(pageSize + 16384, size - start));
    }
    let b = page.subarray(p - start);
    if (b.length < 16) b = read(p, Math.min(16384, size - p));
    const mime = b.readUInt16LE(0), ns = String.fromCharCode(b[3]);
    const urlStart = mime === 0xffff ? 12 : 16;
    let end = b.indexOf(0, urlStart), titleEnd = end < 0 ? -1 : b.indexOf(0, end + 1);
    if (titleEnd < 0) {
      b = read(p, Math.min(16384, size - p));
      end = b.indexOf(0, urlStart); titleEnd = end < 0 ? -1 : b.indexOf(0, end + 1);
    }
    if (end < 0 || titleEnd < 0) throw Error('Directory entry too long');
    const url = b.toString('utf8', urlStart, end);
    const title = b.toString('utf8', end + 1, titleEnd) || url;
    records[i] = mime === 0xffff
      ? {ns,url,title,redirect:b.readUInt32LE(8)}
      : {ns,url,title,mime:mimes[mime] || 'application/octet-stream',
         cluster:b.readUInt32LE(8),blob:b.readUInt32LE(12)};
    if (++scanned % 100000 === 0) console.log('Read ' + scanned + ' of ' + count + ' directory entries');
  }
  function resolve(i) {
    let r = records[i];
    for (let n = 0; r?.redirect !== undefined && n < 16; n++) r = records[r.redirect];
    return r && r.redirect === undefined ? r : null;
  }
  function hash(s) {
    let h = 2166136261;
    for (const b of Buffer.from(s)) h = Math.imul(h ^ b, 16777619) >>> 0;
    return h & 255;
  }
  const shards = Array.from({length:256}, () => []), prefixes = new Map();
  for (let i = 0; i < count; i++) {
    const r = records[i], dest = resolve(i);
    if (!dest) continue;
    shards[hash(r.ns + r.url)].push([r.ns,r.url,r.title,dest.mime,dest.cluster,dest.blob]);
    if ((r.ns === 'C' || r.ns === 'A') && dest.mime.includes('html')) {
      const key = Buffer.from(r.ns + r.url).subarray(0,2).toString('hex');
      if (!prefixes.has(key)) prefixes.set(key, []);
      prefixes.get(key).push([r.url,r.title]);
    }
  }
  for (let i = 0; i < 256; i++)
    fs.writeFileSync(path.join(out, 'h' + i.toString(16).padStart(2,'0') + '.json'), JSON.stringify(shards[i]));
  for (const [key, entries] of prefixes)
    fs.writeFileSync(path.join(out, 'p' + key + '.json'), JSON.stringify(entries));
  fs.writeFileSync(path.join(out,'info.json'), JSON.stringify({
    version:1, size, uuid:h.subarray(8,24).toString('hex'), entries:count
  }));
  console.log('Catalog created in ' + out);
} finally { fs.closeSync(fd); }
