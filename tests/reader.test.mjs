import test from 'node:test';
import assert from 'node:assert/strict';
import { ZimReader } from '../web/reader.mjs';

// A tiny uncompressed ZIM with one redirect and two article entries.
function fixture() {
  const bytes = new Uint8Array(1024);
  const v = new DataView(bytes.buffer);
  const encode = s => new TextEncoder().encode(s);
  const u32 = (p, n) => v.setUint32(p, n, true);
  const u64 = (p, n) => v.setBigUint64(p, BigInt(n), true);
  u32(0, 0x044d495a);
  v.setUint16(4, 6, true);
  u32(24, 3); u32(28, 1);
  u64(32, 128); u64(48, 160); u64(56, 80);
  u32(64, 1); u64(72, 900);
  bytes.set(encode('text/html\0\0'), 80);
  for (const [i, pos] of [256, 320, 384].entries()) u64(128 + i * 8, pos);
  u64(160, 512);
  function entry(pos, url, redirect = false) {
    v.setUint16(pos, redirect ? 0xffff : 0, true);
    bytes[pos + 3] = 'A'.charCodeAt(0);
    u32(pos + 8, redirect ? 1 : 0);
    const text = encode(url + '\0\0');
    bytes.set(text, pos + (redirect ? 12 : 16));
  }
  entry(256, 'Alias', true);
  entry(320, 'Example');
  entry(384, 'Example_more');
  const html = encode('<p>Hello</p>');
  bytes[512] = 1; // Uncompressed cluster, with 32-bit blob offsets.
  u32(513, 8); u32(517, 8 + html.length);
  bytes.set(html, 521);
  return bytes;
}

test('reads ranges, resolves redirects, searches prefixes and caches articles', async () => {
  const bytes = fixture();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (url !== '/archive.zim') return new Response(null, {status:404});
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range);
    return new Response(bytes.slice(+first, +last + 1), {
      status:206, headers:{'Content-Range': `bytes ${first}-${last}/${bytes.length}`}
    });
  };
  try {
    const reader = await new ZimReader('/archive.zim').init();
    const alias = await reader.find('A', 'Alias');
    assert.equal((await reader.resolve(alias)).url, 'Example');
    assert.deepEqual((await reader.prefix('A', 'Example')).map(e => e.url), ['Example', 'Example_more']);
    const article = await reader.article(alias);
    assert.equal(new TextDecoder().decode(article.bytes), '<p>Hello</p>');
    assert.equal((await reader.article(alias)).source, 'memory');
    assert.equal(await reader.find('A', 'Missing'), null);
    await assert.rejects(reader.read(-1, 1), /Invalid byte range/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
