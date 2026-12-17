import fs from 'node:fs';

const [archive, reader] = process.argv.slice(2);
if (!archive || !reader) {
  console.error('Usage: node make-index.mjs archive.zim path/to/reader.mjs');
  process.exit(1);
}
const fd = fs.openSync(archive, 'r');
try {
  const size = fs.fstatSync(fd).size;
  function read(pos, len) {
    if (pos < 0 || pos + len > size) throw Error('Invalid archive offset');
    const b = Buffer.alloc(len);
    if (fs.readSync(fd, b, 0, len, pos) !== len) throw Error('Short read');
    return b;
  }
  const h = read(0, 80);
  if (h.readUInt32LE(0) !== 0x044d495a) throw Error('Not a ZIM archive');
  const entries = h.readUInt32LE(24);
  const table = Number(h.readBigUInt64LE(32));
  const stride = 512, keys = [];
  for (let i = 0; i < entries; i += stride) {
    const pos = Number(read(table + i * 8, 8).readBigUInt64LE());
    let b = read(pos, Math.min(512, size - pos));
    const start = b.readUInt16LE(0) === 0xffff ? 12 : 16;
    let end = b.indexOf(0, start);
    if (end < 0) {
      b = read(pos, Math.min(16384, size - pos));
      end = b.indexOf(0, start);
    }
    if (end < 0) throw Error('Directory URL too long');
    keys.push(String.fromCharCode(b[3]) + b.toString('utf8', start, end));
  }
  const index = {uuid:h.subarray(8,24).toString('hex'), size, stride, keys};
  const source = fs.readFileSync(reader, 'utf8');
  const marker = /^const EMBEDDED_INDEX = .*;$/m;
  if (!marker.test(source)) throw Error('Reader index marker not found');
  const updated = source.replace(marker, () => 'const EMBEDDED_INDEX = ' + JSON.stringify(index) + ';');
  fs.writeFileSync(reader, updated);
  console.log(`Indexed ${keys.length} checkpoints in ${reader}`);
} finally { fs.closeSync(fd); }
