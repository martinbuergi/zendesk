/* Page model shared by the apps (browser) and the MCP server, runner and tests (Node). */
let parser = typeof DOMParser === 'undefined'
  ? null
  : (html) => new DOMParser().parseFromString(html, 'text/html');

/** Node has no DOMParser: pass one in (see mcp/node-dom.js). */
export const setParser = (fn) => { parser = fn; };

export const parseHtml = (html) => parser(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`);

const squash = (s) => (s || '').replace(/\s+/g, ' ').trim();
export const slug = (s) => squash(s).toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '');
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
}[c]));

/** Small non-cryptographic hash (cyrb53). Used to notice changes, not for security. */
export function hash(str) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Web address of a document → document path. "/" → "/index", "/a/" → "/a/index". */
export function docPath(path) {
  let p = (path || '/').split(/[?#]/)[0].replace(/\.html$/, '');
  if (!p.startsWith('/')) p = `/${p}`;
  return p.endsWith('/') ? `${p}index` : p;
}
/** Document path → web address. "/index" → "/". */
export const webPath = (path) => path.replace(/\/index$/, '/');

/** Glob match: "/customer/*" matches everything below, "/pricing" only that page. */
export function matches(glob, path) {
  if (!glob || glob === '/' || glob === '/*' || glob === '*') return true;
  return glob.split(',').map((g) => g.trim()).filter(Boolean).some((g) => {
    const rx = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*');
    return new RegExp(`^${rx}$`).test(path) || new RegExp(`^${rx}$`).test(webPath(path));
  });
}

const BLOCKY = 'p,h1,h2,h3,h4,h5,h6,li,ul,ol,div,table,tr,td,th,pre,blockquote,picture,hr';

export class Page {
  constructor(path, html, info = {}) {
    this.path = docPath(path);
    this.info = info;
    const open = html.search(/<main[^>]*>/i);
    const close = html.lastIndexOf('</main>');
    if (open >= 0 && close > open) {
      const start = html.indexOf('>', open) + 1;
      this.pre = html.slice(0, start);
      this.post = html.slice(close);
      this.inner = html.slice(start, close);
    } else {
      this.pre = '<body><header></header><main>';
      this.post = '</main><footer></footer></body>';
      this.inner = html;
    }
  }

  get main() {
    if (!this.dom) {
      this.dom = parseHtml(`<main>${this.inner}</main>`).querySelector('main');
      this.dom.normalize(); // Node's parser splits text at every "&": browsers do not
    }
    return this.dom;
  }

  get html() {
    return `${this.pre}${this.dom ? this.dom.innerHTML : this.inner}${this.post}`;
  }

  /** Blocks in document order, without the metadata block. */
  get blocks() {
    return [...this.main.children].flatMap((sec, section) => [...sec.children]
      .filter((el) => el.tagName === 'DIV' && el.className)
      .map((el) => {
        const [name, ...variants] = el.className.split(/\s+/);
        return { name, variants, el, section };
      })).filter((b) => !['metadata', 'section-metadata'].includes(b.name));
  }

  get metaBlock() { return this.main.querySelector('div.metadata'); }

  get meta() {
    const out = {};
    [...(this.metaBlock?.children || [])].forEach((row) => {
      const [k, v] = row.children;
      if (!k || !v) return;
      const key = slug(k.textContent);
      out[key] = v.querySelector('img')?.getAttribute('src') || squash(v.textContent);
    });
    return out;
  }

  /** Sets (or with an empty value removes) a metadata entry. */
  setMeta(key, value) {
    const doc = this.main.ownerDocument;
    let block = this.metaBlock;
    if (!block) {
      if (!value) return;
      const sec = doc.createElement('div');
      block = doc.createElement('div');
      block.className = 'metadata';
      sec.append(block);
      this.main.append(sec);
    }
    let row = [...block.children].find((r) => slug(r.children[0]?.textContent) === slug(key));
    if (!value) { row?.remove(); return; }
    if (!row) {
      row = doc.createElement('div');
      row.innerHTML = `<div>${esc(key)}</div><div></div>`;
      block.append(row);
    }
    row.children[1].innerHTML = '';
    const p = doc.createElement('p');
    p.textContent = value;
    row.children[1].append(p);
  }

  get h1() { return squash(this.main.querySelector('h1')?.textContent); }

  get title() { return this.meta.title || this.h1 || this.path.split('/').pop(); }

  get description() { return this.meta.description || ''; }

  get headings() {
    return [...this.main.querySelectorAll('h1,h2,h3,h4,h5,h6')]
      .map((el) => ({ level: Number(el.tagName[1]), text: squash(el.textContent), el }));
  }

  get links() {
    return [...this.main.querySelectorAll('a[href]')]
      .map((el) => ({ href: el.getAttribute('href'), text: squash(el.textContent), el }));
  }

  get images() {
    return [...this.main.querySelectorAll('img')]
      .map((el) => ({ src: el.getAttribute('src'), alt: squash(el.getAttribute('alt')), el }));
  }

  /** Smallest pieces of visible text: paragraphs, headings, list items, plain cells. */
  get chunks() {
    const meta = this.metaBlock;
    return [...this.main.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,td,div,pre')]
      .filter((el) => (!meta || !meta.contains(el)) && !el.closest('div.section-metadata') && !el.querySelector(BLOCKY))
      .map((el) => ({ el, tag: el.tagName.toLowerCase(), text: squash(el.textContent) }))
      .filter((c) => c.text);
  }

  get text() { return this.chunks.map((c) => c.text).join('\n'); }

  get words() { return this.text.split(/\s+/).filter(Boolean).length; }

  /**
   * Fingerprint of what an author would call "the content": structure, text, links, images.
   * Ignores ids, image sizes and white space, which editor and pipeline rewrite on their own.
   */
  get fingerprint() {
    const out = [];
    const walk = (node) => {
      if (node.nodeType === 3) { const t = squash(node.textContent); if (t) out.push(t); return; }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === 'source' || tag === 'br') return;
      if (tag === 'a') out.push(`>${node.getAttribute('href')}`);
      else if (tag === 'img') out.push(`#${(node.getAttribute('src') || '').split('?')[0]}|${node.getAttribute('alt') || ''}`);
      else if (node.className) out.push(`.${node.className}`);
      else if (/^(h\d|li|strong|em|code)$/.test(tag)) out.push(tag);
      [...node.childNodes].forEach(walk);
    };
    walk(this.main);
    return hash(out.join('\u0001'));
  }

  clone() { return new Page(this.path, this.html, this.info); }
}

/** Resolves an authored link to a document path on this site, or null when it leaves the site. */
export function localTarget(href, client) {
  if (!href || /^(mailto|tel|javascript|self|data):/i.test(href) || href.startsWith('#')) return null;
  if (href.startsWith('/') && !href.startsWith('//')) return docPath(href);
  try {
    const u = new URL(href);
    const own = [`main--${client.site}--${client.org}.aem.page`, `main--${client.site}--${client.org}.aem.live`, ...(client.hosts || [])];
    return own.includes(u.host) ? docPath(u.pathname) : null;
  } catch { return null; }
}

/** Lines of `b` that are not in `a`, and the reverse. Good enough to explain a change to a person. */
export function diffChunks(a, b) {
  const count = (list) => list.reduce((m, t) => m.set(t, (m.get(t) || 0) + 1), new Map());
  const left = count(a);
  const right = count(b);
  const only = (list, other) => {
    const seen = new Map(other);
    return list.filter((t) => { const n = seen.get(t) || 0; if (n) seen.set(t, n - 1); return !n; });
  };
  return { removed: only(a, right), added: only(b, left) };
}

export const pool = async (items, limit, fn) => {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next; next += 1; out[i] = await fn(items[i], i); }
  }));
  return out;
};

/** Loads every page (and sheet) below `root`. Hidden folders are always skipped. */
export async function loadSite(client, { root = '/', skip = ['/library/*', '/drafts/*'], onProgress } = {}) {
  const base = root === '/' ? '' : root.replace(/\/\*?$/, '');
  const skips = skip.filter((s) => !`${base}/`.startsWith(s.replace('*', '')));
  const files = [];
  const crawl = async (dirs) => {
    const next = [];
    await pool(dirs, 6, async (dir) => {
      (await client.list(dir)).forEach((f) => {
        if (f.name.startsWith('.') || skips.some((s) => matches(s, `${f.path}/`))) return;
        if (!f.ext) next.push(f.path);
        else if (f.ext === 'html' || f.ext === 'json') files.push(f);
      });
    });
    if (next.length) await crawl(next);
  };
  await crawl([base]);
  let done = 0;
  const pages = [];
  const sheets = [];
  await pool(files, 10, async (f) => {
    if (f.ext === 'json') {
      const json = await client.getJson(f.path);
      if (json) sheets.push({ path: f.path, json });
    } else {
      const html = await client.getHtml(f.path);
      if (html !== null) pages.push(new Page(f.path, html, { lastModified: f.lastModified }));
    }
    done += 1;
    onProgress?.(done, files.length);
  });
  pages.sort((a, b) => a.path.localeCompare(b.path));
  return { client, root: base || '/', pages, sheets, byPath: new Map(pages.map((p) => [p.path, p])) };
}
