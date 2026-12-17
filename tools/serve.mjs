import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const archive = process.argv[2];
const catalog = process.argv[3];
if (!archive) { console.error('Usage: node serve.mjs path-to-archive.zim'); process.exit(1); }
const size = fs.statSync(archive).size;
const files = new Set(['index.html','styles.css','app.mjs','reader.mjs','cache.mjs','article-renderer.mjs','vendor/fzstd.mjs','vendor/fzstd-LICENSE.txt']);
http.createServer((req,res) => {
  const p = new URL(req.url,'http://localhost').pathname;
  if (catalog && /^\/catalog\/(?:info|h[0-9a-f]{2}|p[0-9a-f]{4})\.json$/.test(p)) {
    const file = path.join(catalog, p.slice('/catalog/'.length));
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {'Content-Type':'application/json'});
    fs.createReadStream(file).pipe(res); return;
  }
  if (p === '/archive.zim') {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (!m || +m[1] > +m[2] || +m[2] >= size) {
      res.writeHead(416, {'Content-Range':`bytes */${size}`}); res.end(); return;
    }
    const start = +m[1], end = +m[2];
    res.writeHead(206, {'Content-Type':'application/octet-stream','Accept-Ranges':'bytes',
      'Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':end-start+1});
    fs.createReadStream(archive,{start,end}).pipe(res); return;
  }
  const name = p === '/' ? 'index.html' : p.slice(1);
  if (!files.has(name)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {'Content-Type':name.endsWith('.css') ? 'text/css' : name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain'});
  fs.createReadStream(path.join(dir,name)).pipe(res);
}).listen(8080,'127.0.0.1',() => console.log('Open http://127.0.0.1:8080'));
