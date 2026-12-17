// Render inert article HTML and load its media only as it approaches the viewport.
// The caller owns navigation; generation checks prevent stale requests replacing a newer page.
export function createArticleRenderer({zim, root, article, results, message, articleUrl, keyOf, getNamespace, getGeneration, onDisplay}) {
  let observer, tableObserver;
  const mediaCache = new Map();
  let mediaBytes = 0;
  function clearArticle() {
    observer?.disconnect();
    tableObserver?.disconnect();
    root.replaceChildren();
    article.hidden = true;
  }
  function cachedMedia(key, content) {
    if (mediaCache.has(key)) {
      const value = mediaCache.get(key); mediaCache.delete(key); mediaCache.set(key,value); return value.url;
    }
    const url = URL.createObjectURL(new Blob([content.bytes], {type:content.entry.mime}));
    const size = content.bytes.byteLength;
    mediaCache.set(key,{url,size}); mediaBytes += size;
    while ((mediaCache.size > 64 || mediaBytes > 24 * 1024 * 1024) && mediaCache.size > 1) {
      const oldest = mediaCache.keys().next().value;
      const item = mediaCache.get(oldest);
      URL.revokeObjectURL(item.url); mediaBytes -= item.size; mediaCache.delete(oldest);
    }
    return url;
  }
  function baseFor(e) {
    return new URL('https://zim.invalid/' + e.ns + '/' + e.url.split('/').map(encodeURIComponent).join('/'));
  }
  function target(value, base) {
    try {
      // Bare wiki titles can contain a colon, which URL otherwise treats as a scheme.
      if (/^[^/\s:]+:/.test(value) && !/^(https?|mailto|data|blob|javascript|tel):/i.test(value)) value = './' + value;
      const u = new URL(value, base);
      if (u.origin !== 'https://zim.invalid') {
        if (!/(^|\.)wikipedia\.org$/i.test(u.hostname) || !u.pathname.startsWith('/wiki/')) return null;
        return {ns:getNamespace(), url:decodeURIComponent(u.pathname.slice(6)), hash:u.hash};
      }
      const path = decodeURIComponent(u.pathname.slice(1));
      if (path.length < 3 || path[1] !== '/') return null;
      return {ns:path[0], url:path.slice(2), hash:u.hash};
    } catch { return null; }
  }
  function scrollFragment(hash) {
    try {
      const id = decodeURIComponent(hash.replace(/^#/, ''));
      if (id) root.getElementById(id)?.scrollIntoView();
      else window.scrollTo(0, 0);
    } catch { /* Ignore malformed fragments. */ }
  }
  async function show(entry, hash, g) {
    onDisplay(null);
    message(''); results.replaceChildren(); clearArticle();
    const loading = setTimeout(() => {
      if (g === getGeneration()) message('Loading article…');
    }, 180);
    try {
      const {entry:resolved,bytes,source} = await zim.article(entry);
      if (g !== getGeneration()) return;
      if (!resolved.mime.includes('html')) throw Error('This entry is not an HTML article');
      const charset = /charset=([^; ]+)/i.exec(resolved.mime)?.[1] || 'utf-8';
      // Template contents stay inert while URLs are rewritten, avoiding unwanted
      // requests to the ESP32 for relative image and stylesheet paths.
      const template = document.createElement('template');
      template.innerHTML = new TextDecoder(charset).decode(bytes);
      const doc = template.content;
      doc.querySelectorAll('script,iframe,object,embed,base,meta,form,style,link').forEach(n => n.remove());
      const base = baseFor(resolved);
      const resources = [];
      for (const el of doc.querySelectorAll('*')) {
        for (const attr of [...el.attributes]) {
          if (/^on/i.test(attr.name) || ['srcset','action','formaction','target'].includes(attr.name.toLowerCase())) el.removeAttribute(attr.name);
        }
        const tag = el.localName.toLowerCase();
        const href = el.getAttribute('href') || el.getAttribute('xlink:href');
        if (tag === 'a') {
          el.removeAttribute('href'); el.removeAttribute('xlink:href');
          if (href?.startsWith('#')) {
            el.setAttribute('href', articleUrl(resolved, href));
          } else if (href) {
            const t = target(href, base);
            if (t) el.setAttribute('href', articleUrl(t, t.hash));
          }
          continue;
        }
        for (const attr of ['src','href','xlink:href','poster']) {
          if (!el.hasAttribute(attr)) continue;
          const t = target(el.getAttribute(attr), base);
          el.removeAttribute(attr);
          if (t && (['img','source','video','image'].includes(tag) || tag === 'link' && el.getAttribute('rel') === 'stylesheet')) {
            resources.push({el, t, attr, tag});
          }
        }
      }
      // Wikipedia tables often carry narrow inline widths intended for its own
      // stylesheet. Let cells size to their content and scroll wide tables.
      for (const table of doc.querySelectorAll('table')) {
        for (const cell of [table, ...table.querySelectorAll('col,colgroup,th,td')]) {
          cell.removeAttribute('width');
          for (const prop of ['width','min-width','max-width','table-layout','word-break','overflow-wrap','white-space'])
            cell.style?.removeProperty(prop);
        }
        if (table.parentElement?.closest('table')) continue;
        const scroller = document.createElement('div');
        const infobox = table.classList.contains('infobox');
        const layout = table.getAttribute('role') === 'presentation' ||
          (!infobox && !table.querySelector('th') && table.rows.length > 0 && table.rows.length <= 3);
        scroller.className = 'table-scroll' + (infobox ? ' table-infobox' : '') + (layout ? ' table-layout' : '');
        scroller.setAttribute('tabindex','0');
        scroller.setAttribute('role','region');
        scroller.setAttribute('aria-label','Scrollable table');
        table.before(scroller); scroller.append(table);
      }
      const style = document.createElement('style');
      style.textContent = `
        :host{display:block;color:var(--ink,#202c32);font:17px/1.7 system-ui,sans-serif;overflow-wrap:break-word}
        h1,h2,h3{line-height:1.2;letter-spacing:-.035em;color:inherit}
        h1{font:700 clamp(30px,5vw,46px)/1.12 Georgia,serif;margin:0 0 22px}
        h2{font-size:25px;border-bottom:1px solid var(--line,#ddd);padding-bottom:8px;margin-top:1.6em}
        h3{font-size:20px} p,ul,ol{margin:0 0 1em}
        a[href]{color:var(--accent,#176c68);cursor:pointer;text-decoration:underline;text-underline-offset:3px}
        a[href]:focus-visible{outline:2px solid var(--accent)}
        img,svg,video{max-width:100%;height:auto} figure{margin:18px 0;padding:12px;background:var(--soft,#eee);border-radius:12px}
        figcaption,small{font-size:13px;color:var(--muted,#607078)}
        .table-scroll{display:block;clear:both;width:100%;max-width:100%;overflow-x:auto;margin:16px 0;-webkit-overflow-scrolling:touch}
        table{width:auto!important;min-width:0!important;max-width:none!important;table-layout:auto!important;
          border-collapse:separate;border-spacing:0;font-size:.92em}
        .table-scroll > table{width:max-content!important;min-width:100%!important}
        td,th{display:table-cell!important;border:1px solid var(--line,#ddd);padding:8px 10px;
          width:auto!important;min-width:7rem!important;max-width:24rem!important;white-space:normal!important;
          word-break:normal!important;overflow-wrap:anywhere!important;vertical-align:top;height:auto!important}
        .table-scroll td *,.table-scroll th *{max-width:100%!important;white-space:normal!important;
          overflow-wrap:anywhere!important;position:static!important;float:none!important}
        .table-scroll img,.table-scroll svg,.table-scroll video{max-width:100%!important;height:auto!important}
        .table-infobox{max-width:420px;background:var(--soft,#eee);border-radius:8px}
        .table-infobox td,.table-infobox th{min-width:5rem!important}
        .table-scroll.has-overflow::before{content:'Swipe or scroll to see more →';display:block;position:sticky;left:0;
          width:fit-content;color:var(--muted,#607078);font-size:12px;padding:3px 0}
        .table-layout > table{width:100%!important}
        .table-layout > table > :is(thead,tbody,tfoot) > tr > :is(td,th){min-width:0!important;max-width:none!important}
        @media(max-width:700px){
          td,th{padding:6px 8px}.table-infobox{max-width:100%}
          .table-layout > table,.table-layout > table > :is(thead,tbody,tfoot),
          .table-layout > table > :is(thead,tbody,tfoot) > tr,
          .table-layout > table > :is(thead,tbody,tfoot) > tr > :is(td,th){
            display:block!important;width:100%!important;min-width:0!important;max-width:100%!important
          }
        }
      `;
      root.append(style);
      for (const node of [...doc.childNodes]) root.append(document.adoptNode(node));
      // Resources were adopted with their elements. Discard nodes outside the rendered tree.
      article.hidden = false;
      if ('ResizeObserver' in window) {
        tableObserver = new ResizeObserver(entries => {
          for (const {target:el} of entries) {
            if (el.classList.contains('table-scroll'))
              el.classList.toggle('has-overflow', el.scrollWidth > el.clientWidth + 2);
          }
        });
        for (const el of root.querySelectorAll('.table-scroll')) {
          tableObserver.observe(el);
          if (el.firstElementChild) tableObserver.observe(el.firstElementChild);
          el.classList.toggle('has-overflow', el.scrollWidth > el.clientWidth + 2);
        }
      }
      // Links inside redirected articles use the resolved title.
      onDisplay(keyOf(resolved));
      message(resolved.title + (source === 'archive' ? '' : ' · Cached'));
      if (hash) requestAnimationFrame(() => scrollFragment(hash));
      else window.scrollTo(0, 0);
      const queue = [], seen = new Set();
      let active = 0;
      async function pump() {
        while (active < 3 && queue.length && g === getGeneration()) {
          const item = queue.shift(); active++;
          (async () => {
            try {
              const key = item.t.ns + '/' + item.t.url;
              if (mediaCache.has(key)) {
                item.el.setAttribute(item.attr, cachedMedia(key)); return;
              }
              const e = await zim.find(item.t.ns, item.t.url);
              if (g !== getGeneration()) return;
              if (!e) throw Error('Resource not found');
              const c = await zim.content(e);
              if (g !== getGeneration()) return;
              item.el.setAttribute(item.attr, cachedMedia(key,c));
            } catch (err) { console.warn('Resource unavailable', item.t.url, err); }
            finally { active--; pump(); }
          })();
        }
      }
      function enqueue(item) {
        if (seen.has(item)) return;
        seen.add(item); queue.push(item); pump();
      }
      if ('IntersectionObserver' in window) {
        const items = new Map(resources.map(r => [r.el, r]));
        observer = new IntersectionObserver(entries => {
          for (const e of entries) if (e.isIntersecting) {
            observer.unobserve(e.target); enqueue(items.get(e.target));
          }
        }, {rootMargin:'160px'});
        for (const r of resources) {
          if (!root.contains(r.el)) continue;
          if (r.tag === 'link') enqueue(r); else observer.observe(r.el);
        }
      } else for (const r of resources) if (root.contains(r.el)) enqueue(r);
    } catch (err) { if (g === getGeneration()) message(err.message); }
    finally { clearTimeout(loading); }
  }

  return {show, clearArticle, scrollFragment};
}
