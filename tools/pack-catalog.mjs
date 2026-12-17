import fs from 'node:fs';
import path from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';

const [source,dest] = process.argv.slice(2);
if (!source || !dest) throw Error('Usage: node pack-catalog.mjs source new-directory');
const info = fs.readFileSync(path.join(source,'info.json'));
if (JSON.parse(info).version !== 1) throw Error('Expected catalog v1');
fs.mkdirSync(dest);
let before = 0, after = 0;
for (const name of fs.readdirSync(source)) {
  if (!/^(h[0-9a-f]{2}|p[0-9a-f]{4})\.json$/.test(name)) continue;
  const raw = fs.readFileSync(path.join(source,name));
  JSON.parse(raw);
  const packed = gzipSync(raw,{level:6});
  const file = path.join(dest,name);
  fs.writeFileSync(file,packed);
  if (!gunzipSync(fs.readFileSync(file)).equals(raw)) throw Error(name);
  before += raw.length;
  after += packed.length;
}
fs.writeFileSync(path.join(dest,'info.json'),info);
console.log({before,after});
