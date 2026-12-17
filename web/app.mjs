import { ZimReader } from './reader.mjs';
import { createArticleRenderer } from './article-renderer.mjs';
const zim = new ZimReader('/archive.zim');
const $ = id => document.getElementById(id);
const article = $('article'), root = article.attachShadow({mode:'open'});
const results = $('results'), status = $('status');
function updateThemeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  $('theme').setAttribute('aria-pressed', String(dark));
  $('theme').textContent = dark ? 'Light mode' : 'Dark mode';
}
updateThemeButton();
$('theme').onclick = () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('wiki-theme', theme); } catch { /* Storage may be disabled. */ }
  updateThemeButton();
};
let namespace = 'C', generation = 0, home, homePromise, displayedKey;
const keyOf = e => e.ns + '/' + e.url;
function articleUrl(e, hash = '') {
  const p = new URLSearchParams({a:keyOf(e)});
  if (hash) p.set('s', hash.replace(/^#/, ''));
  return '#' + p.toString();
}
const message = s => { status.textContent = s; };
const {show: renderArticle, clearArticle, scrollFragment} = createArticleRenderer({
  zim, root, article, results, message, articleUrl, keyOf,
  getNamespace: () => namespace,
  getGeneration: () => generation,
  onDisplay: key => { displayedKey = key; }
});
function show(entry, hash = '') {
  return renderArticle(entry, hash, ++generation);
}
async function search(query) {
  window.scrollTo(0,0);
  const g = ++generation; clearArticle(); displayedKey = null; results.replaceChildren();
  const q = query.trim().replace(/ /g,'_');
  if (!q) return;
  message('Searching titles…');
  try {
    let entries = [];
    for (const v of new Set([q[0].toUpperCase()+q.slice(1), q])) {
      entries = await zim.prefix(namespace,v);
      if (g !== generation) return;
      if (entries.length) break;
    }
    for (const e of entries) {
      const a = document.createElement('a'); a.textContent = e.title.replace(/_/g,' ');
      a.href = articleUrl(e);
      results.append(a);
    }
    message(entries.length ? entries.length + ' matching titles (prefix search)' : 'No matching titles');
  } catch (err) { if (g === generation) message(err.message); }
}
let lastRoute, searchTimer, editing = false;
const scrollPositions = new Map();
// The browser cannot restore scroll inside an asynchronously rendered article.
history.scrollRestoration = 'manual';
addEventListener('scroll', () => {
  if (lastRoute === undefined) return;
  scrollPositions.set(lastRoute, window.scrollY);
  if (scrollPositions.size > 100) scrollPositions.delete(scrollPositions.keys().next().value);
}, {passive:true});
function getHome() {
  if (!homePromise) {
    homePromise = zim.entry(zim.main).then(entry => zim.resolve(entry)).catch(err => {
      homePromise = null;
      throw err;
    });
  }
  return homePromise;
}
function openSearch(q, live) {
  const hash = '#' + new URLSearchParams({q});
  if (location.hash !== hash) {
    // Keep one history entry per search, including type-ahead selections.
    history[editing ? 'replaceState' : 'pushState'](null, '', hash);
    route();
  }
  editing = live;
}
async function route(event) {
  clearTimeout(searchTimer);
  const hash = location.hash;
  if (hash === lastRoute) return;
  editing = false;
  lastRoute = hash;
  const p = new URLSearchParams(hash.slice(1));
  if (p.has('a')) {
    const key = p.get('a'), slash = key.indexOf('/');
    if (slash < 1 || slash === key.length - 1) { message('Invalid article URL'); return; }
    const section = p.get('s') || '';
    $('query').value = '';
    if (displayedKey === key) scrollFragment(section);
    else await show({ns:key.slice(0,slash),url:key.slice(slash+1),lazy:true}, section);
  } else if (p.has('q')) {
    $('query').value = p.get('q');
    await search(p.get('q'));
  } else {
    $('query').value = '';
    if (zim.main < zim.entries) {
      const currentHash = hash;
      home = await getHome();
      if (location.hash !== currentHash) return;
      if (displayedKey === keyOf(home)) { results.replaceChildren(); scrollFragment(''); }
      else await show(home);
    }
  }
  if (event?.type === 'popstate' && location.hash === hash && scrollPositions.has(hash)) {
    requestAnimationFrame(() => {
      if (location.hash === hash) window.scrollTo(0, scrollPositions.get(hash) || 0);
    });
  }
}
$('search').onsubmit = e => {
  e.preventDefault(); clearTimeout(searchTimer);
  const q = $('query').value.trim();
  if (q) openSearch(q, false);
};
// Article and section links use normal hash navigation so Back and Forward
// retain each section jump in the browser's history.
document.querySelector('.brand').onclick = e => {
  if (!location.hash && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    e.preventDefault(); lastRoute = undefined; route();
  }
};
$('query').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('query').value.trim();
  if (zim.catalog && q.length >= 2) searchTimer = setTimeout(() => openSearch(q,true),350);
});
document.addEventListener('keydown', e => {
  if (e.key === '/' && !['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)) { e.preventDefault(); $('query').focus(); }
});
try {
  await zim.init();
  if (zim.main < zim.entries) {
    const main = await zim.entry(zim.main);
    namespace = main.ns === 'A' ? 'A' : 'C';
  } else message('Ready. Search by article title.');
  addEventListener('popstate', route);
  addEventListener('hashchange', route);
  await route();
} catch (err) { message('Archive error: ' + err.message); }
