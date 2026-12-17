import { LitElement, html, nothing } from 'da-lit';
import { createApi } from './api.js';
import { createZip } from './zip.js';
import {
  TYPES, isAsset, joinPath, parentPath, basename, splitName, sanitizeName, uniqueName,
  validateUpload, formatDate, parseTags, getUrls, getRenditions, parseQuery, matches,
  sortItems, pool, toInsertHtml, normalizeMeta, metaDocPath,
} from './utils.js';

const SDK_URL = 'https://da.live/nx/utils/sdk.js';
const SEARCH_CAP = 5000;
const THUMB_CONCURRENCY = 6;
const META_CONCURRENCY = 6;
const TYPE_FILTERS = [
  { id: 'image', label: 'Images' },
  { id: 'svg', label: 'SVG' },
  { id: 'video', label: 'Video' },
  { id: 'pdf', label: 'PDF' },
];
const ACCEPT = [...TYPES.image, ...TYPES.svg, ...TYPES.video, ...TYPES.pdf].map((e) => `.${e}`).join(',');

async function loadStyle(url) {
  const resp = await fetch(url);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(await resp.text());
  return sheet;
}
const styles = loadStyle(new URL('./dam.css', import.meta.url).href);

const ICONS = {
  folder: 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01',
  svg: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 3v18M4 7.5l16 9M20 7.5l-16 9',
  video: 'M4 6h12v12H4zM16 10l4-2.5v9L16 14',
  pdf: 'M6 3h9l5 5v13H6zM15 3v5h5M9 13h6M9 17h4',
  document: 'M6 3h9l5 5v13H6zM15 3v5h5M9 12h6M9 15h6M9 18h6',
  other: 'M6 3h9l5 5v13H6zM15 3v5h5',
};
const icon = (type) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d=${ICONS[type] || ICONS.other}/></svg>`;

export class DamApp extends LitElement {
  static properties = {
    api: { attribute: false },
    actions: { attribute: false },
    mode: { type: String },
    user: { attribute: false },
    _path: { state: true },
    _items: { state: true },
    _loading: { state: true },
    _sheet: { state: true },
    _usage: { state: true },
    _view: { state: true },
    _sort: { state: true },
    _query: { state: true },
    _types: { state: true },
    _tag: { state: true },
    _showPages: { state: true },
    _results: { state: true },
    _searching: { state: true },
    _selected: { state: true },
    _focused: { state: true },
    _status: { state: true },
    _busy: { state: true },
    _toasts: { state: true },
    _dialog: { state: true },
    _dragging: { state: true },
    _thumbs: { state: true },
  };

  constructor() {
    super();
    this.mode = 'app';
    this._path = '/';
    this._items = [];
    this._sheet = { assets: new Map(), tags: [] };
    this._usage = null;
    this._view = 'grid';
    this._sort = 'name';
    this._query = '';
    this._types = new Set();
    this._tag = '';
    this._showPages = false;
    this._results = null;
    this._selected = new Set();
    this._toasts = [];
    this._thumbs = new Map();
    this._thumbQueue = [];
    this._thumbPending = new Set();
    this._thumbSource = new Set();
    this._thumbActive = 0;
    this._index = null;
  }

  get _storageKey() { return `dam:${this.api.org}/${this.api.repo}`; }

  async connectedCallback() {
    super.connectedCallback();
    this.shadowRoot.adoptedStyleSheets = [await styles];
    const saved = JSON.parse(localStorage.getItem(this._storageKey) || '{}');
    this._view = saved.view || 'grid';
    this._observer = new IntersectionObserver((entries) => this._onVisible(entries), { rootMargin: '200px' });
    this.api.loadUsage()
      .then((usage) => { this._usage = usage; })
      .catch(() => { this._usage = new Map(); });
    try {
      await this.api.ensureSetup();
    } catch (e) {
      this._toast(e.message, 'error');
    }
    this._loadTags();
    await this._open(this._inRoot(saved.path) ? saved.path : this.api.root);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._observer?.disconnect();
    this._thumbs.forEach((url) => url.startsWith('blob:') && URL.revokeObjectURL(url));
  }

  updated(changed) {
    this.shadowRoot.querySelectorAll('[data-thumb]:not([data-observed])').forEach((el) => {
      el.dataset.observed = '';
      this._observer.observe(el);
    });
    if (changed.has('_focused') && changed.get('_focused')?.path !== this._focused?.path) {
      this._fillMetaForm();
    }
  }

  // Lit reuses the form fields between assets and keeps unsaved typing, so refill them explicitly.
  _fillMetaForm() {
    const form = this.shadowRoot.querySelector('form.meta');
    if (!form || !this._focused) { return; }
    const meta = this._meta(this._focused) || {};
    const values = {
      title: meta.title, alt: meta.alt, description: meta.description, tags: (meta.tags || []).join(', '),
    };
    Object.entries(values).forEach(([name, value]) => {
      if (form.elements[name] && form.elements[name].type !== 'hidden') { form.elements[name].value = value || ''; }
    });
  }

  _inRoot(path) {
    const { root } = this.api;
    return Boolean(path) && (root === '/' || path === root || path.startsWith(`${root}/`));
  }

  _persist() {
    localStorage.setItem(this._storageKey, JSON.stringify({ path: this._path, view: this._view }));
  }

  // --- Data ---

  async _loadTags() {
    try {
      this._sheet = { ...this._sheet, tags: await this.api.loadTags() };
    } catch (e) {
      this._toast(e.message, 'error');
    }
  }

  // Metadata documents are read on demand and cached: null means the asset has none.
  async _loadMeta(items) {
    const todo = items.filter((i) => isAsset(i) && !this._sheet.assets.has(i.path));
    if (!todo.length) { return; }
    const results = await pool(todo, META_CONCURRENCY, (item) => this.api.readMeta(item.path));
    const assets = new Map(this._sheet.assets);
    todo.forEach((item, i) => {
      if (results[i].ok) { assets.set(item.path, results[i].value); }
    });
    this._sheet = { ...this._sheet, assets };
  }

  _setMeta(path, meta) {
    this._sheet = { ...this._sheet, assets: new Map(this._sheet.assets).set(path, meta) };
  }

  async _open(path) {
    this._loading = true;
    this._selected = new Set();
    this._focused = null;
    try {
      this._items = await this.api.list(path);
      this._path = path;
      this._loadMeta(this._items);
    } catch (e) {
      if (path !== this.api.root) { return this._open(this.api.root); }
      this._items = [];
      this._toast(e.message, 'error');
    } finally {
      this._loading = false;
    }
    this._persist();
    if (this._isFiltering) { this._search(); }
    return undefined;
  }

  _refresh() {
    this._index = null;
    this._sheet = { ...this._sheet, assets: new Map() };
    return this._open(this._path);
  }

  get _isFiltering() {
    return Boolean(this._query.trim() || this._types.size || this._tag);
  }

  async _search() {
    if (!this._isFiltering) {
      this._cancelCrawl();
      this._results = null;
      return;
    }
    const root = this._path;
    if (this._index?.root !== root) {
      if (this._crawl?.root !== root) { this._startCrawl(root); }
      const { controller, promise } = this._crawl;
      const items = await promise;
      // Ignore a crawl that was cancelled or finished after the user navigated away.
      if (controller.signal.aborted || this._path !== root) { return; }
      this._crawl = null;
      this._searching = false;
      this._index = { root, items, capped: items.length >= SEARCH_CAP };
      if (!this._isFiltering) { return; }
    }
    const query = parseQuery(this._query);
    const opts = { types: [...this._types], tags: this._tag ? [this._tag] : [] };
    this._results = this._index.items.filter((item) => item.type !== 'folder'
      && matches(item, this._sheet.assets.get(item.path), query, opts));
  }

  _startCrawl(root) {
    this._cancelCrawl();
    const controller = new AbortController();
    this._searching = true;
    const promise = this.api.walk(root, {
      max: SEARCH_CAP,
      signal: controller.signal,
      onProgress: (count) => { if (!controller.signal.aborted) { this._searching = count; } },
    }).then(async (items) => {
      if (!controller.signal.aborted) { await this._loadMeta(items); }
      return items;
    });
    this._crawl = { root, controller, promise };
  }

  _cancelCrawl() {
    this._crawl?.controller.abort();
    this._crawl = null;
    this._searching = false;
  }

  get _visible() {
    const source = this._results || this._items;
    const shown = source.filter((item) => this._showPages || item.type !== 'document');
    return sortItems(shown, this._sort, this._sheet.assets);
  }

  _meta(item) { return this._sheet.assets.get(item.path); }

  _urls(item) { return getUrls(this.api.org, this.api.repo, item.path); }

  _formUrl(item) {
    const doc = metaDocPath(item.path).replace(/\.html$/, '');
    return `https://da.live/form#/${this.api.org}/${this.api.repo}${doc}`;
  }

  // --- Thumbnails: delivered rendition first, authenticated DA source as fallback ---

  _onVisible(entries) {
    entries.filter((e) => e.isIntersecting).forEach(({ target }) => {
      this._observer.unobserve(target);
      const { thumb } = target.dataset;
      if (!this._thumbs.has(thumb)) { this._queueThumb(thumb); }
    });
  }

  _queueThumb(path) {
    if (this._thumbPending.has(path)) { return; }
    this._thumbPending.add(path);
    this._thumbQueue.push(path);
    this._drainThumbs();
  }

  async _drainThumbs() {
    while (this._thumbActive < THUMB_CONCURRENCY && this._thumbQueue.length) {
      const path = this._thumbQueue.shift();
      this._thumbActive += 1;
      this.api.getBlob(path)
        .then((blob) => this._setThumb(path, URL.createObjectURL(blob)))
        .catch(() => this._setThumb(path, 'error'))
        .finally(() => {
          this._thumbPending.delete(path);
          this._thumbActive -= 1;
          this._drainThumbs();
        });
    }
  }

  _setThumb(path, url) {
    this._thumbs = new Map(this._thumbs).set(path, url);
  }

  _dropThumb(path) {
    const url = this._thumbs.get(path);
    if (url?.startsWith('blob:')) { URL.revokeObjectURL(url); }
    const next = new Map(this._thumbs);
    next.delete(path);
    this._thumbs = next;
  }

  _renderThumb(item, large = false) {
    if (item.type === 'folder') { return html`<div class="thumb folder">${icon('folder')}</div>`; }
    if (item.type !== 'image' && item.type !== 'svg') {
      return html`<div class="thumb file">${icon(item.type)}<span>${item.ext}</span></div>`;
    }
    const src = this._thumbs.get(item.path);
    if (src === 'error') { return html`<div class="thumb file">${icon(item.type)}<span>${item.ext}</span></div>`; }
    if (src) { return html`<div class="thumb"><img src=${src} alt="" loading="lazy"></div>`; }
    if (item.type === 'image' && !this._thumbSource.has(item.path)) {
      // Delivered rendition is small and cached; fails if never previewed or the site is protected.
      const preview = `${this._urls(item).preview}?width=${large ? 750 : 400}&format=webply&optimize=medium&v=${item.lastModified}`;
      return html`<div class="thumb"><img src=${preview} alt="" loading="lazy"
        @error=${() => { this._thumbSource.add(item.path); this._queueThumb(item.path); }}></div>`;
    }
    if (large) { queueMicrotask(() => this._queueThumb(item.path)); }
    return html`<div class="thumb loading" data-thumb=${item.path}>${icon(item.type)}</div>`;
  }

  // --- Feedback ---

  _toast(message, kind = 'info') {
    const toast = { id: crypto.randomUUID(), message, kind };
    this._toasts = [...this._toasts, toast];
    setTimeout(() => { this._toasts = this._toasts.filter((t) => t !== toast); }, kind === 'error' ? 8000 : 4000);
  }

  async _run(label, fn) {
    this._busy = { label };
    try {
      const result = await fn((done, total) => { this._busy = { label, done, total }; });
      return result;
    } catch (e) {
      this._toast(e.message || String(e), 'error');
      return undefined;
    } finally {
      this._busy = null;
    }
  }

  // --- Selection ---

  get _selection() {
    const all = this._results || this._items;
    return all.filter((item) => this._selected.has(item.path));
  }

  _toggle(item, additive) {
    const next = new Set(additive ? this._selected : []);
    if (!additive || !next.delete(item.path)) { next.add(item.path); }
    this._selected = next;
  }

  _onItemClick(e, item) {
    if (e.target.closest('input[type=checkbox]')) { return; }
    if (e.metaKey || e.ctrlKey) {
      this._toggle(item, true);
      return;
    }
    if (item.type === 'folder') {
      this._clearFilters();
      this._open(item.path);
      return;
    }
    this._selected = new Set([item.path]);
    this._focus(item);
  }

  _onItemKey(e, item) {
    if (e.key === 'Enter') { this._onItemClick(e, item); }
    if (e.key === ' ') {
      e.preventDefault();
      this._toggle(item, true);
    }
  }

  async _focus(item) {
    this._focused = item;
    this._status = null;
    if (item.type === 'folder') { return; }
    try {
      const status = await this.api.status(item.path);
      if (this._focused === item) { this._status = status; }
    } catch {
      if (this._focused === item) { this._status = { error: true }; }
    }
  }

  _onSearchInput(e) {
    this._query = e.target.value;
    clearTimeout(this._debounce);
    this._debounce = setTimeout(() => this._search(), 250);
  }

  _toggleType(type) {
    const types = new Set(this._types);
    if (!types.delete(type)) { types.add(type); }
    this._types = types;
    this._search();
  }

  _onBrowserKey(e) {
    if (e.key !== 'Escape') { return; }
    this._selected = new Set();
    this._focused = null;
  }

  _clearFilters() {
    this._cancelCrawl();
    this._query = '';
    this._types = new Set();
    this._tag = '';
    this._results = null;
  }

  // --- Upload ---

  async _upload(files) {
    const list = [...files];
    if (!list.length) { return; }
    const taken = new Set(this._items.map((i) => i.name));
    const queue = [];
    list.forEach((file) => {
      const check = validateUpload(file);
      if (!check.ok) {
        this._toast(check.error, 'error');
        return;
      }
      if (check.warning) { this._toast(check.warning); }
      const name = uniqueName(sanitizeName(file.name), taken);
      taken.add(name);
      queue.push({ file, path: joinPath(this._path, name) });
    });
    if (!queue.length) { return; }
    const ok = await this._run(`Uploading ${queue.length} file(s)`, async (progress) => {
      let done = 0;
      const results = await pool(queue, 3, async ({ path, file }) => {
        await this.api.upload(path, file);
        done += 1;
        progress(done, queue.length);
      });
      const failed = results.filter((r) => !r.ok);
      if (failed.length) { throw new Error(`${failed.length} upload(s) failed: ${failed[0].error.message}`); }
      return true;
    });
    if (ok) { this._toast(`Uploaded ${queue.length} file(s)`); }
    await this._refresh();
  }

  async _replace(item, file) {
    if (splitName(file.name).ext !== item.ext) {
      this._toast(`Replace with a .${item.ext} file to keep references working`, 'error');
      return;
    }
    const check = validateUpload(file);
    if (!check.ok) {
      this._toast(check.error, 'error');
      return;
    }
    const ok = await this._run('Replacing', async () => {
      await this.api.upload(item.path, file);
      return true;
    });
    if (!ok) { return; }
    this._dropThumb(item.path);
    this._thumbSource.add(item.path);
    this._toast('Replaced. Preview and publish to update the delivered file.');
    await this._refresh();
  }

  _onDrop(e) {
    e.preventDefault();
    this._dragging = false;
    if (e.dataTransfer?.files?.length) { this._upload(e.dataTransfer.files); }
  }

  _onDragOver(e) {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) { return; }
    e.preventDefault();
    this._dragging = true;
  }

  _pickFiles(onPick, multiple = true, accept = ACCEPT) {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    input.accept = accept;
    input.addEventListener('change', () => onPick(input.files));
    input.click();
  }

  // --- Metadata ---

  // The tag list is re-read before it is extended, so tags added elsewhere are kept.
  async _addTags(tags) {
    if (tags.every((t) => this._sheet.tags.includes(t))) { return; }
    const current = await this.api.loadTags();
    const next = parseTags([...current, ...tags]);
    this._sheet = {
      ...this._sheet,
      tags: next.length === current.length ? current : await this.api.saveTags(next),
    };
  }

  async _saveMeta(e, item) {
    e.preventDefault();
    const meta = normalizeMeta(Object.fromEntries(new FormData(e.target)));
    const ok = await this._run('Saving metadata', async () => {
      await this.api.writeMeta(item.path, meta);
      this._setMeta(item.path, meta);
      await this._addTags(meta.tags);
      return true;
    });
    if (ok) {
      this._toast('Metadata saved');
      if (this._isFiltering) { this._search(); }
    }
  }

  // --- File operations ---

  async _download(items) {
    if (items.length === 1 && items[0].type !== 'folder') {
      const [item] = items;
      const blob = await this._run('Downloading', () => this.api.getBlob(item.path));
      if (blob) { this._save(blob, item.name); }
      return;
    }
    const zip = await this._run('Preparing download', async (progress) => {
      const files = [];
      for (const item of items) {
        if (item.type === 'folder') {
          const tree = await this.api.walk(item.path);
          const base = parentPath(item.path);
          tree.filter((i) => i.type !== 'folder')
            .forEach((i) => files.push({ path: i.path, name: i.path.slice(base === '/' ? 1 : base.length + 1) }));
        } else {
          files.push({ path: item.path, name: item.name });
        }
      }
      let done = 0;
      const results = await pool(files, 4, async (file) => {
        const blob = await this.api.getBlob(file.path);
        done += 1;
        progress(done, files.length);
        return { name: file.name, data: new Uint8Array(await blob.arrayBuffer()) };
      });
      return createZip(results.filter((r) => r.ok).map((r) => r.value));
    });
    if (zip) { this._save(zip, `${basename(this._path) || this.api.repo}-assets.zip`); }
  }

  _save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async _transfer(items, target, verb) {
    const label = verb === 'move' ? 'Moving' : 'Copying';
    const done = await this._run(`${label} ${items.length} item(s)`, async (progress) => {
      const existing = new Set((await this.api.list(target)).map((i) => i.name));
      const pairs = [];
      const todo = items.filter((item) => verb !== 'move' || parentPath(item.path) !== target);
      const inside = todo.find((item) => target === item.path || target.startsWith(`${item.path}/`));
      if (inside) { throw new Error(`Cannot ${verb} ${inside.name} into itself`); }
      // The api carries each asset's metadata document along.
      for (const item of todo) {
        const name = uniqueName(item.name, existing);
        existing.add(name);
        const to = joinPath(target, name);
        await this.api[verb](item, to, { onProgress: progress });
        pairs.push([item.path, to]);
      }
      return pairs.length;
    });
    if (done !== undefined) { this._toast(`${verb === 'move' ? 'Moved' : 'Copied'} ${done} item(s)`); }
    await this._refresh();
  }

  async _rename(item, name) {
    const ext = item.type === 'folder' ? '' : item.ext;
    const stem = ext ? name.replace(new RegExp(`\\.${ext}$`, 'i'), '') : name;
    const clean = sanitizeName(ext ? `${stem}.${ext}` : stem, { keepExt: Boolean(ext) });
    if (clean === item.name) { return; }
    const siblings = await this.api.list(parentPath(item.path));
    if (siblings.some((i) => i.name === clean)) {
      this._toast(`${clean} already exists`, 'error');
      return;
    }
    const to = joinPath(parentPath(item.path), clean);
    const ok = await this._run('Renaming', async () => {
      await this.api.move(item, to);
      return true;
    });
    if (ok) { this._toast(`Renamed to ${clean}. Pages that reference the old path need updating.`); }
    await this._refresh();
  }

  async _delete(items) {
    const ok = await this._run(`Deleting ${items.length} item(s)`, async (progress) => {
      let done = 0;
      const results = await pool(items, 4, async (item) => {
        await this.api.remove(item);
        done += 1;
        progress(done, items.length);
      });
      const failed = results.filter((r) => !r.ok);
      if (failed.length) { throw new Error(`${failed.length} item(s) could not be deleted`); }
      return true;
    });
    if (ok) { this._toast(`Deleted ${items.length} item(s)`); }
    await this._refresh();
  }

  async _createFolder(name) {
    const clean = sanitizeName(name, { keepExt: false });
    if (this._items.some((i) => i.name === clean)) {
      this._toast(`${clean} already exists`, 'error');
      return;
    }
    await this._run('Creating folder', () => this.api.createFolder(joinPath(this._path, clean)));
    await this._refresh();
  }

  async _aem(items, action) {
    const files = items.filter((i) => i.type !== 'folder');
    const labels = { preview: 'Previewing', publish: 'Publishing', unpublish: 'Unpublishing' };
    const ok = await this._run(`${labels[action]} ${files.length} file(s)`, async (progress) => {
      let done = 0;
      const results = await pool(files, 3, async (item) => {
        // Publishing requires a current preview, so publish always previews first.
        if (action === 'publish') { await this.api.preview(item.path); }
        await this.api[action](item.path);
        done += 1;
        progress(done, files.length);
      });
      const failed = results.filter((r) => !r.ok);
      if (failed.length) { throw new Error(`${failed.length} file(s) failed: ${failed[0].error.message}`); }
      return true;
    });
    const past = { preview: 'Previewed', publish: 'Published', unpublish: 'Unpublished' };
    if (ok) { this._toast(`${past[action]} ${files.length} file(s)`); }
    if (this._focused) { this._focus(this._focused); }
  }

  async _bulkTag(items, add, remove) {
    const files = items.filter(isAsset);
    const ok = await this._run('Tagging', async (progress) => {
      let done = 0;
      const results = await pool(files, META_CONCURRENCY, async (item) => {
        const cached = this._sheet.assets.has(item.path);
        const meta = (cached ? this._meta(item) : await this.api.readMeta(item.path))
          || normalizeMeta();
        const tags = parseTags([...meta.tags, ...add]).filter((t) => !remove.includes(t));
        const next = { ...meta, tags };
        await this.api.writeMeta(item.path, next);
        this._setMeta(item.path, next);
        done += 1;
        progress(done, files.length);
      });
      await this._addTags(add);
      const failed = results.filter((r) => !r.ok);
      if (failed.length) { throw new Error(`${failed.length} item(s) could not be tagged`); }
      return true;
    });
    if (ok) { this._toast(`Updated tags on ${files.length} item(s)`); }
  }

  async _saveTags(tags) {
    const ok = await this._run('Saving tags', async () => {
      this._sheet = { ...this._sheet, tags: await this.api.saveTags(tags) };
      return true;
    });
    if (ok) { this._toast('Tags saved'); }
  }

  _insert(items) {
    const htmlOut = items.filter(isAsset)
      .map((item) => toInsertHtml(item, this._meta(item), this._urls(item)))
      .join('');
    if (!htmlOut) { return; }
    if (this.mode === 'plugin' && this.actions?.sendHTML) {
      this.actions.sendHTML(htmlOut);
      this.actions.closeLibrary?.();
      return;
    }
    const plain = items.map((item) => this._urls(item).live).join('\n');
    navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([htmlOut], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    })]).then(() => this._toast('Copied. Paste into a document.'))
      .catch(() => this._toast('Clipboard is not available', 'error'));
  }

  _copy(text) {
    navigator.clipboard.writeText(text)
      .then(() => this._toast('Copied'))
      .catch(() => this._toast('Clipboard is not available', 'error'));
  }

  // --- Dialogs ---

  _openDialog(dialog) {
    this._dialog = dialog;
    this.updateComplete.then(() => {
      const el = this.shadowRoot.querySelector('dialog');
      if (el && !el.open) { el.showModal(); }
      el?.querySelector('[autofocus]')?.focus();
    });
  }

  _closeDialog() {
    this.shadowRoot.querySelector('dialog')?.close();
    this._dialog = null;
  }

  async _openPicker(items, verb) {
    this._openDialog({ kind: 'pick', items, verb, path: this._path, folders: null });
    this._loadPicker(this._path);
  }

  async _loadPicker(path) {
    this._dialog = { ...this._dialog, path, folders: null };
    try {
      const list = await this.api.list(path);
      if (this._dialog?.kind !== 'pick') { return; }
      this._dialog = { ...this._dialog, folders: sortItems(list.filter((i) => i.type === 'folder')) };
    } catch (e) {
      this._toast(e.message, 'error');
    }
  }

  _onSubmitDialog(e) {
    e.preventDefault();
    const { kind } = this._dialog;
    const data = Object.fromEntries(new FormData(e.target));
    const dialog = this._dialog;
    this._closeDialog();
    if (kind === 'folder' && data.name.trim()) { this._createFolder(data.name.trim()); }
    if (kind === 'rename' && data.name.trim()) { this._rename(dialog.item, data.name.trim()); }
    if (kind === 'delete') { this._delete(dialog.items); }
    if (kind === 'pick') { this._transfer(dialog.items, dialog.path, dialog.verb); }
    if (kind === 'tag') { this._bulkTag(dialog.items, parseTags(data.add), parseTags(data.remove)); }
    if (kind === 'tags') { this._saveTags(parseTags(data.tags.split('\n'))); }
  }

  _renderDialog() {
    const d = this._dialog;
    if (!d) { return nothing; }
    const titles = {
      folder: 'New folder',
      rename: `Rename ${d.item?.name}`,
      delete: `Delete ${d.items?.length} item(s)?`,
      pick: `${d.verb === 'move' ? 'Move' : 'Copy'} ${d.items?.length} item(s) to…`,
      tag: `Tag ${d.items?.length} item(s)`,
      tags: 'Manage tags',
    };
    const confirm = {
      folder: 'Create', rename: 'Rename', delete: 'Delete', pick: d.verb === 'move' ? 'Move here' : 'Copy here', tag: 'Apply', tags: 'Save',
    };
    return html`
      <dialog @close=${() => { this._dialog = null; }} @cancel=${() => { this._dialog = null; }}>
        <form @submit=${this._onSubmitDialog}>
          <h2>${titles[d.kind]}</h2>
          ${this._renderDialogBody(d)}
          <div class="dialog-actions">
            <button type="button" class="quiet" @click=${this._closeDialog}>Cancel</button>
            <button type="submit" class=${d.kind === 'delete' ? 'negative' : 'accent'}>${confirm[d.kind]}</button>
          </div>
        </form>
      </dialog>`;
  }

  _renderDialogBody(d) {
    if (d.kind === 'folder') {
      return html`<label>Name<input name="name" required autofocus placeholder="e.g. campaign-2026"></label>
        <p class="hint">Lowercase letters, numbers and hyphens. Other characters are replaced.</p>`;
    }
    if (d.kind === 'rename') {
      const { stem } = d.item.type === 'folder' ? { stem: d.item.name } : splitName(d.item.name);
      return html`<label>Name<input name="name" required autofocus .value=${stem}></label>
        <p class="hint">Pages that link to the old path are not updated automatically.
        ${this._usageFor(d.item).length ? html`<strong>This asset is used on ${this._usageFor(d.item).length} page(s).</strong>` : nothing}</p>`;
    }
    if (d.kind === 'delete') {
      const used = d.items.filter((i) => this._usageFor(i).length);
      return html`<p>This removes the source from Experience Workspace. Published copies stay live until unpublished.</p>
        <ul class="plain">${d.items.slice(0, 8).map((i) => html`<li>${i.path}</li>`)}${d.items.length > 8 ? html`<li>…and ${d.items.length - 8} more</li>` : nothing}</ul>
        ${used.length ? html`<p class="warning">${used.length} of these are still used on pages.</p>` : nothing}`;
    }
    if (d.kind === 'pick') {
      const crumbs = this._crumbs(d.path);
      return html`
        <nav class="crumbs small" aria-label="Destination folder">${crumbs.map((c, i) => html`${i ? html`<span class="sep">/</span>` : nothing}<button type="button" class="link" @click=${() => this._loadPicker(c.path)}>${c.label}</button>`)}</nav>
        <ul class="picker">
          ${d.folders === null ? html`<li class="hint">Loading…</li>` : nothing}
          ${d.folders?.length === 0 ? html`<li class="hint">No subfolders</li>` : nothing}
          ${d.folders?.map((f) => html`<li><button type="button" @click=${() => this._loadPicker(f.path)} ?disabled=${d.items.some((i) => i.path === f.path)}>${icon('folder')} ${f.name}</button></li>`)}
        </ul>
        <p class="hint">Destination: <code>${d.path}</code></p>`;
    }
    if (d.kind === 'tag') {
      return html`
        <label>Add tags<input name="add" list="dam-tags" autofocus placeholder="comma separated"></label>
        <label>Remove tags<input name="remove" list="dam-tags" placeholder="comma separated"></label>
        ${this._renderTagList()}`;
    }
    if (d.kind === 'tags') {
      return html`<label>One tag per line<textarea name="tags" rows="12" autofocus .value=${this._sheet.tags.join('\n')}></textarea></label>
        <p class="hint">Tags suggested when editing assets. Removing a tag here keeps it on assets that already use it.</p>`;
    }
    return nothing;
  }

  _renderTagList() {
    return html`<datalist id="dam-tags">${this._sheet.tags.map((t) => html`<option value=${t}></option>`)}</datalist>`;
  }

  // --- Rendering ---

  _crumbs(path) {
    const { root } = this.api;
    const base = root === '/' ? '' : root;
    const parts = path.slice(base.length).split('/').filter(Boolean);
    return [
      { label: basename(root) || this.api.repo, path: root },
      ...parts.map((part, i) => ({ label: part, path: `${base}/${parts.slice(0, i + 1).join('/')}` })),
    ];
  }

  _usageFor(item) {
    return [...(this._usage?.get(item.path) || [])];
  }

  _renderToolbar() {
    return html`
      <header class="toolbar">
        <nav class="crumbs" aria-label="Folder">
          ${this._crumbs(this._path).map((c, i, all) => (i === all.length - 1
            ? html`<span aria-current="page">${c.label}</span>`
            : html`<button class="link" @click=${() => { this._clearFilters(); this._open(c.path); }}>${c.label}</button><span class="sep">/</span>`))}
        </nav>
        <div class="search">
          <input type="search" placeholder="Search this folder and below (try tag:hero, is:noalt)" .value=${this._query}
            @input=${this._onSearchInput}>
        </div>
        <div class="buttons">
          <button class="accent" @click=${() => this._pickFiles((files) => this._upload(files))}>Upload</button>
          <button @click=${() => this._openDialog({ kind: 'folder' })}>New folder</button>
          <button class="quiet" @click=${() => this._openDialog({ kind: 'tags' })}>Tags</button>
        </div>
      </header>
      <div class="filters">
        ${TYPE_FILTERS.map((f) => html`<button class="chip" aria-pressed=${this._types.has(f.id)}
          @click=${() => this._toggleType(f.id)}>${f.label}</button>`)}
        <select aria-label="Tag" @change=${(e) => { this._tag = e.target.value; this._search(); }}>
          <option value="" ?selected=${!this._tag}>All tags</option>
          ${this._sheet.tags.map((t) => html`<option ?selected=${this._tag === t}>${t}</option>`)}
        </select>
        <label class="check"><input type="checkbox" .checked=${this._showPages} @change=${(e) => { this._showPages = e.target.checked; }}> Show pages</label>
        <span class="spacer"></span>
        <select aria-label="Sort" @change=${(e) => { this._sort = e.target.value; }}>
          ${['name', 'modified', 'type', 'title'].map((s) => html`<option value=${s} ?selected=${this._sort === s}>Sort: ${s}</option>`)}
        </select>
        <div class="segmented" role="group" aria-label="View">
          ${['grid', 'list'].map((v) => html`<button aria-pressed=${this._view === v} @click=${() => { this._view = v; this._persist(); }}>${v === 'grid' ? 'Grid' : 'List'}</button>`)}
        </div>
      </div>`;
  }

  _renderSelectionBar() {
    const items = this._selection;
    if (!items.length) { return nothing; }
    const files = items.filter((i) => i.type !== 'folder');
    return html`
      <div class="selection" role="toolbar" aria-label="Selection">
        <strong>${items.length} selected</strong>
        ${this.mode === 'plugin' && files.some(isAsset) ? html`<button class="accent" @click=${() => this._insert(items)}>Insert</button>` : nothing}
        <button @click=${() => this._download(items)}>Download</button>
        <button @click=${() => this._openPicker(items, 'move')}>Move</button>
        <button @click=${() => this._openPicker(items, 'copy')}>Copy</button>
        ${files.length ? html`<button @click=${() => this._openDialog({ kind: 'tag', items: files })}>Tag</button>
          <button @click=${() => this._aem(files, 'preview')}>Preview</button>
          <button @click=${() => this._aem(files, 'publish')}>Publish</button>` : nothing}
        ${items.length === 1 ? html`<button @click=${() => this._openDialog({ kind: 'rename', item: items[0] })}>Rename</button>` : nothing}
        <button class="negative" @click=${() => this._openDialog({ kind: 'delete', items })}>Delete</button>
        <button class="quiet" @click=${() => { this._selected = new Set(); }}>Clear</button>
      </div>`;
  }

  _renderItem(item) {
    const meta = this._meta(item);
    const selected = this._selected.has(item.path);
    const label = meta?.title || item.name;
    const checkbox = html`<input type="checkbox" aria-label="Select ${item.name}" .checked=${selected}
      @click=${(e) => e.stopPropagation()} @change=${() => this._toggle(item, true)}>`;
    const usage = this._usageFor(item).length;
    const flags = html`
      ${item.type === 'image' && !meta?.alt ? html`<span class="flag" title="No alt text">no alt</span>` : nothing}
      ${usage ? html`<span class="flag used" title="Used on ${usage} page(s)">${usage} ref</span>` : nothing}`;
    if (this._view === 'list') {
      return html`
        <tr class=${selected ? 'selected' : ''} tabindex="0" @click=${(e) => this._onItemClick(e, item)} @keydown=${(e) => this._onItemKey(e, item)}>
          <td>${checkbox}</td>
          <td class="cell-thumb">${this._renderThumb(item)}</td>
          <td><span class="name">${label}</span>${this._results ? html`<span class="path">${parentPath(item.path)}</span>` : nothing}</td>
          <td>${item.type === 'folder' ? 'Folder' : item.ext.toUpperCase()}</td>
          <td>${(meta?.tags || []).join(', ')}</td>
          <td>${flags}</td>
          <td>${formatDate(item.lastModified)}</td>
        </tr>`;
    }
    return html`
      <li class="card ${selected ? 'selected' : ''}" tabindex="0" title=${item.path}
        @click=${(e) => this._onItemClick(e, item)} @keydown=${(e) => this._onItemKey(e, item)}>
        ${this._renderThumb(item)}
        <div class="card-body">
          ${checkbox}
          <span class="name">${label}</span>
        </div>
        <div class="card-meta">${item.type === 'folder' ? 'Folder' : item.ext.toUpperCase()} ${flags}</div>
      </li>`;
  }

  _renderBrowser() {
    if (this._loading) { return html`<p class="empty">Loading…</p>`; }
    if (this._searching) { return html`<p class="empty">Searching… ${typeof this._searching === 'number' ? `${this._searching} items scanned` : ''}</p>`; }
    const items = this._visible;
    const capped = this._results && this._index?.capped;
    if (!items.length) {
      return html`<div class="empty">
        ${this._results ? html`<p>No assets match.</p>` : html`<p>This folder is empty.</p><p>Drop files here or use Upload.</p>`}
      </div>`;
    }
    const header = this._results ? html`<p class="result-count">${items.length} result(s) in ${this._path}${capped ? ` (first ${SEARCH_CAP} items scanned)` : ''}</p>` : nothing;
    if (this._view === 'list') {
      return html`${header}<table class="list">
        <thead><tr><th></th><th></th><th>Name</th><th>Type</th><th>Tags</th><th></th><th>Modified</th></tr></thead>
        <tbody>${items.map((i) => this._renderItem(i))}</tbody></table>`;
    }
    return html`${header}<ul class="grid">${items.map((i) => this._renderItem(i))}</ul>`;
  }

  _renderDetails() {
    const item = this._focused;
    if (!item) { return nothing; }
    const meta = this._meta(item) || {};
    const urls = this._urls(item);
    const usage = this._usageFor(item);
    const published = this._status?.live?.status === 200;
    const previewed = this._status?.preview?.status === 200;
    const renditions = previewed ? getRenditions(item, urls.preview) : [];
    return html`
      <aside class="details" aria-label="Details">
        <header>
          <h2 title=${item.name}>${item.name}</h2>
          <button class="quiet icon-button" aria-label="Close details" @click=${() => { this._focused = null; }}>✕</button>
        </header>
        <div class="preview">${this._renderThumb(item, true)}</div>
        ${this.mode === 'plugin' && isAsset(item) ? html`<button class="accent wide" @click=${() => this._insert([item])}>Insert into document</button>` : nothing}
        <dl class="facts">
          <dt>Path</dt><dd><code>${item.path}</code></dd>
          <dt>Modified</dt><dd>${formatDate(item.lastModified)}</dd>
          <dt>Status</dt><dd>${this._renderStatus()}</dd>
          ${isAsset(item) ? html`<dt>Metadata</dt><dd>${this._meta(item)
            ? html`<a href=${this._formUrl(item)} target="_blank" rel="noopener">${metaDocPath(item.path).replace(/\.html$/, '')}</a>`
            : 'none yet'}</dd>` : nothing}
        </dl>
        <div class="row">
          <button @click=${() => this._download([item])}>Download</button>
          <button @click=${() => this._pickFiles((files) => files[0] && this._replace(item, files[0]), false, `.${item.ext}`)}>Replace</button>
          <button @click=${() => this._aem([item], 'preview')}>Preview</button>
          <button @click=${() => this._aem([item], 'publish')}>Publish</button>
          ${published ? html`<button @click=${() => this._aem([item], 'unpublish')}>Unpublish</button>` : nothing}
        </div>
        <form class="meta" @submit=${(e) => this._saveMeta(e, item)}>
          <h3>Metadata</h3>
          <label>Title<input name="title" .value=${meta.title || ''}></label>
          ${item.type === 'image' || item.type === 'svg' ? html`<label>Alt text<input name="alt" .value=${meta.alt || ''} placeholder="Describe the image for screen readers"></label>` : html`<input type="hidden" name="alt" value="">`}
          <label>Description<textarea name="description" rows="3" .value=${meta.description || ''}></textarea></label>
          <label>Tags<input name="tags" list="dam-tags" .value=${(meta.tags || []).join(', ')} placeholder="comma separated"></label>
          ${this._renderTagList()}
          <button type="submit" class="accent">Save metadata</button>
        </form>
        <section>
          <h3>Links</h3>
          <ul class="links">
            ${Object.entries({ Source: urls.source, Preview: urls.preview, Live: urls.live }).map(([label, url]) => html`
              <li><a href=${url} target="_blank" rel="noopener">${label}</a><button class="quiet" @click=${() => this._copy(url)}>Copy</button></li>`)}
          </ul>
        </section>
        ${renditions.length ? html`<section>
          <h3>Renditions</h3>
          <ul class="links">${renditions.map((r) => html`<li><a href=${r.url} target="_blank" rel="noopener">${r.label}</a><button class="quiet" @click=${() => this._copy(r.url)}>Copy</button></li>`)}</ul>
          <p class="hint">Generated by Edge Delivery Services from the previewed file.</p>
        </section>` : nothing}
        <section>
          <h3>References</h3>
          ${this._renderUsage(usage)}
        </section>
      </aside>`;
  }

  _renderStatus() {
    if (!this._status) { return html`<span class="hint">Checking…</span>`; }
    if (this._status.error) { return html`<span class="hint">Unavailable</span>`; }
    const badge = (label, state) => html`<span class="badge ${state === 200 ? 'on' : ''}">${label}${state === 200 ? '' : ' –'}</span>`;
    return html`${badge('Preview', this._status.preview?.status)} ${badge('Live', this._status.live?.status)}`;
  }

  _renderUsage(usage) {
    if (this._usage === null) { return html`<p class="hint">Loading…</p>`; }
    if (!this._usage.size) {
      return html`<p class="hint">No usage index found. Open the
        <a href="https://da.live/apps/media-library#/${this.api.org}/${this.api.repo}" target="_blank" rel="noopener">Media Library</a>
        once to build it.</p>`;
    }
    if (!usage.length) { return html`<p class="hint">Not referenced by any indexed page.</p>`; }
    return html`<ul class="links">${usage.map((doc) => html`<li>
      <a href="https://da.live/edit#/${this.api.org}/${this.api.repo}${doc.replace(/\.html$/, '')}" target="_blank" rel="noopener">${doc}</a></li>`)}</ul>`;
  }

  _renderBusy() {
    if (!this._busy) { return nothing; }
    const { label, done, total } = this._busy;
    return html`<div class="busy" role="status">
      <span>${label}${total ? ` (${done}/${total})` : '…'}</span>
      ${total ? html`<progress max=${total} value=${done}></progress>` : html`<progress></progress>`}
    </div>`;
  }

  render() {
    return html`
      ${this._renderToolbar()}
      ${this._renderSelectionBar()}
      <div class="layout ${this._focused ? 'with-details' : ''}">
        <main class="browser ${this._dragging ? 'dragging' : ''}"
          @dragover=${this._onDragOver} @dragleave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { this._dragging = false; } }}
          @drop=${this._onDrop}
          @keydown=${this._onBrowserKey}>
          ${this._renderBrowser()}
          ${this._dragging ? html`<div class="drop-hint">Drop to upload to ${this._path}</div>` : nothing}
        </main>
        ${this._renderDetails()}
      </div>
      ${this._renderBusy()}
      ${this._renderDialog()}
      <div class="toasts" aria-live="polite">
        ${this._toasts.map((t) => html`<div class="toast ${t.kind}">${t.message}</div>`)}
      </div>`;
  }
}

customElements.define('da-dam', DamApp);

function authFetch(token) {
  return (url, opts = {}) => {
    const headers = new Headers(opts.headers);
    if (token) { headers.set('Authorization', `Bearer ${token}`); }
    return fetch(url, { ...opts, headers });
  };
}

/**
 * Mount the DAM. Pass `sdk` to inject a fake SDK (tests, mock page).
 * @param {{ sdk?: Promise<object>, el?: HTMLElement, mode?: string }} [opts]
 */
export default async function init(opts = {}) {
  const {
    sdk, el = document.body, mode = document.body.dataset.mode, root = document.body.dataset.root,
  } = opts;
  if (!sdk && window.self === window.top) {
    el.innerHTML = '<p class="dam-outside">Open this tool from Experience Workspace: <code>https://da.live/app/{org}/{site}/tools/dam</code></p>';
    return null;
  }
  const { context, token, actions } = await (sdk || (await import(SDK_URL)).default);
  const daFetch = actions?.daFetch || authFetch(token);
  const dam = document.createElement('da-dam');
  dam.api = createApi({
    org: context.org, repo: context.repo, daFetch, root: root || undefined,
  });
  dam.actions = actions;
  dam.mode = mode || 'app';
  dam.user = context.email || context.user?.email || '';
  el.replaceChildren(dam);
  return dam;
}

if (!document.body.hasAttribute('data-manual')) { init(); }
