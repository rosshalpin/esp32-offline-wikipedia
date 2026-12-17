// Add small sorted search pages to an existing packed catalog.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
const [src,dest] = process.argv.slice(2);
if (!dest) throw Error('Usage: node fast-search.mjs packed-catalog new-directory');
const info = JSON.parse(fs.readFileSync(path.join(src,'info.json')));
if (info.pages || info.version !== 1) throw Error('Expected original packed catalog');
fs.mkdirSync(dest);
const locations = new Map();
for (const name of fs.readdirSync(src).filter(n=>/^h[0-9a-f]{2}\.json$/.test(n))) {
  const rows = JSON.parse(gunzipSync(fs.readFileSync(path.join(src,name))));
  for (const [ns,url,,mime,cluster,blob] of rows)
    if (mime.includes('html')) locations.set(ns+url,[cluster,blob,mime==='text/html' ? '' : mime]);
}
info.pages = {};
let id = 0x8000;
for (const name of fs.readdirSync(src).filter(n=>/^p[0-9a-f]{4}\.json$/.test(n))) {
  const key = name.slice(1,5), ns = String.fromCharCode(parseInt(key.slice(0,2),16));
  const rows = JSON.parse(gunzipSync(fs.readFileSync(path.join(src,name))));
  const pages = info.pages[key] = [];
  for (let i=0;i<rows.length;i+=1024) {
    if (id>65535) throw Error('Too many pages');
    const file = 'p'+(id++).toString(16)+'.json';
    const page = rows.slice(i,i+1053).map(([url,title])=>{
      const location = locations.get(ns+url);
      if (!location) throw Error('Missing location for '+url);
      return [url,title===url?'':title,...location];
    });
    const raw = Buffer.from(JSON.stringify(page));
    const output = path.join(dest,file);
    fs.writeFileSync(output,gzipSync(raw));
    if (!gunzipSync(fs.readFileSync(output)).equals(raw)) throw Error(file);
    pages.push([rows[Math.min(i+1023,rows.length-1)][0],file]);
  }
}
fs.writeFileSync(path.join(dest,'info.json'),JSON.stringify(info));
console.log(id-0x8000,'verified search pages');
