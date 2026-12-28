/* Two clients with one interface: LiveClient talks to da.live and AEM, DemoClient keeps all in memory. */
import { docPath, webPath } from './page.js';

const DA = 'https://admin.da.live';
const HLX = 'https://admin.hlx.page';
export const STORE = '/.da/ew';

const file = (path) => (/\.[a-z0-9]+$/i.test(path) ? path : `${docPath(path)}.html`);

/**
 * Log entries → one event per page. Paths come as text or, for snapshots, as { path, status }.
 * A snapshot publish is logged several times, each time with all its pages: those count once.
 */
export function readLog(entries) {
  const seen = new Map();
  return entries.flatMap((e) => {
    const event = { preview: e.method === 'DELETE' ? null : 'previewed', live: e.method === 'DELETE' ? 'unpublished' : 'published' }[e.route];
    if (!event || e.status >= 400) return [];
    const list = (e.paths?.length ? e.paths : [e.path]).map((p) => (typeof p === 'string' ? { path: p } : p)).filter((p) => p?.path && !(p.status >= 400));
    return list.flatMap(({ path }) => {
      const key = `${e.snapshotId}|${event}|${path}`;
      if (e.snapshotId && Math.abs(e.timestamp - (seen.get(key) ?? -Infinity)) < 60000) return [];
      seen.set(key, e.timestamp);
      return [{ at: new Date(e.timestamp).toISOString(), user: e.user, path: docPath(path), event }];
    });
  });
}

export class LiveClient {
  /** `fetch` must add the sign-in token (daFetch from the DA SDK does). */
  constructor({ org, site, fetch, user, hosts = [] }) {
    Object.assign(this, { org, site, fetch, hosts, user: user || 'You', demo: false });
  }

  url(api, path = '') { return `${DA}/${api}/${this.org}/${this.site}${path}`; }

  aem(api, path = '') { return `${HLX}/${api}/${this.org}/${this.site}/main${path}`; }

  async call(url, opts, ok404 = false) {
    const resp = await this.fetch(url, opts);
    if (resp.ok) return resp;
    if (ok404 && resp.status === 404) return null;
    const why = resp.headers.get('x-error') || resp.statusText || '';
    throw new Error(`${opts?.method || 'GET'} ${new URL(url).pathname} failed: ${resp.status} ${why}`.trim());
  }

  async list(dir = '') {
    const prefix = `/${this.org}/${this.site}`;
    const out = [];
    let token;
    do {
      const headers = token ? { 'da-continuation-token': token } : {};
      const resp = await this.call(this.url('list', dir), { headers }, true);
      if (!resp) break;
      out.push(...await resp.json());
      const next = resp.headers.get('da-continuation-token');
      token = next !== token ? next : null;
    } while (token);
    return out.map((f) => ({
      name: f.name,
      ext: f.ext,
      lastModified: f.lastModified,
      path: f.path.replace(prefix, '').replace(/\.html$/, ''),
    }));
  }

  async getHtml(path) {
    const resp = await this.call(this.url('source', file(path)), { cache: 'no-store' }, true);
    return resp && resp.text();
  }

  async save(path, body, type) {
    const data = new FormData();
    data.append('data', new Blob([body], { type }));
    await this.call(this.url('source', path), { method: 'POST', body: data });
  }

  putHtml(path, html) { return this.save(file(path), html, 'text/html'); }

  async remove(path) { await this.call(this.url('source', file(path)), { method: 'DELETE' }, true); }

  /** null when there is no such file. An unreadable file is null too, unless `strict`: then it is an error. */
  async getJson(path, { strict } = {}) {
    const resp = await this.call(this.url('source', path.endsWith('.json') ? path : `${path}.json`), { cache: 'no-store' }, true);
    if (!resp) return null;
    try { return await resp.json(); } catch { if (strict) throw new Error(`${path} exists but cannot be read.`); return null; }
  }

  putJson(path, json) {
    return this.save(path.endsWith('.json') ? path : `${path}.json`, JSON.stringify(json), 'application/json');
  }

  async versions(path) {
    const resp = await this.call(this.url('versionlist', file(path)), undefined, true);
    const list = resp ? await resp.json() : [];
    return list.filter((v) => v.url || v.versionId).map((v) => ({
      id: v.versionId || v.url.split('/').pop().split('.')[0], url: v.url, label: v.label || v.versionLabel || '', at: v.timestamp, users: (v.users || []).map((u) => u.email),
    }));
  }

  async createVersion(path, label) {
    await this.call(this.url('versionsource', file(path)), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label }),
    });
    return (await this.versions(path)).find((v) => v.label === label) || null;
  }

  async getVersion(path, { url, id }) {
    const src = url ? `${DA}${url}` : this.url('versionsource', `/${id}`);
    const resp = await this.call(src, undefined, true);
    return resp && resp.text();
  }

  async status(path) {
    const resp = await this.call(this.aem('status', webPath(path)), undefined, true);
    const s = resp ? await resp.json() : {};
    return {
      preview: s.preview?.status === 200 ? s.preview.lastModified : null,
      live: s.live?.status === 200 ? s.live.lastModified : null,
    };
  }

  async preview(path) { await this.call(this.aem('preview', webPath(path)), { method: 'POST' }); }

  async publish(path) { await this.preview(path); await this.call(this.aem('live', webPath(path)), { method: 'POST' }); }

  async unpublish(path) { await this.call(this.aem('live', webPath(path)), { method: 'DELETE' }, true); }

  async log(since) {
    // Long logs come in batches; `links.next` leads to the following one.
    const all = [];
    let url = `${this.aem('log')}?since=${since || '24h'}`;
    for (let i = 0; url && i < 50; i += 1) {
      const { entries = [], links } = await (await this.call(url)).json();
      all.push(...entries);
      url = links?.next?.startsWith(`${HLX}/log/`) && links.next !== url ? links.next : null;
    }
    return readLog(all.sort((a, b) => a.timestamp - b.timestamp));
  }

  async snapshots() {
    const resp = await this.call(this.aem('snapshot'), undefined, true);
    const names = resp ? (await resp.json()).snapshots || [] : [];
    return Promise.all(names.map(async (name) => {
      const r = await this.call(this.aem('snapshot', `/${name}`), undefined, true);
      const manifest = r ? (await r.json()).manifest : {};
      return { name, title: manifest?.title || name, paths: (manifest?.resources || []).map((x) => docPath(x.path)) };
    }));
  }

  /** Pages must be previewed first: a snapshot holds the previewed content. */
  async addToSnapshot(name, title, paths) {
    const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await this.call(this.aem('snapshot', `/${name}`), json({ title }));
    await this.call(this.aem('snapshot', `/${name}/*`), json({ paths: paths.map(webPath) }));
  }

  /**
   * Page or file as a visitor gets it, without sign-in. Returns { status, text }; status 0 means it could not be read.
   * That is always so in the browser: the live site allows no requests from other origins, and apps run on one.
   */
  async publicGet(path) {
    try {
      const r = await fetch(`https://main--${this.site}--${this.org}.aem.live${path}`);
      return { status: r.status, text: r.ok ? await r.text() : '' };
    } catch { return { status: 0, text: '' }; }
  }

  /** Is there a published page, a previewed page or a file from code at this address? null: could not be checked. */
  async exists(path) {
    try {
      const resp = await this.call(this.aem('status', webPath(path)), undefined, true);
      const s = resp ? await resp.json() : {};
      return [s.live, s.preview, s.code].some((x) => x?.status === 200 || x?.redirectLocation);
    } catch { return null; }
  }

  /** Text of the site's robots.txt, or null when it cannot be read. */
  async robots() {
    const open = await this.publicGet('/robots.txt');
    if (open.status === 200) return open.text;
    const resp = await this.call(`${HLX}/config/${this.org}/sites/${this.site}/robots.txt`, undefined, true).catch(() => null);
    return resp ? resp.text() : null;
  }

  editUrl(path) { return `https://da.live/canvas#/${this.org}/${this.site}${path}`; }

  viewUrl(path) { return `https://main--${this.site}--${this.org}.aem.page${webPath(path)}`; }
}

export class DemoClient {
  constructor({ org, site, pages, json = {}, live = {}, snapshots = [], events = [], public: pub = {}, now }) {
    Object.assign(this, { org, site, hosts: [], user: 'Demo Author', demo: true, events, pub, snaps: snapshots });
    this.docs = new Map(Object.entries(pages).map(([p, d]) => [p, { html: d.html, at: d.at }]));
    this.json = new Map(Object.entries(json));
    this.live = new Map(Object.entries(live));
    this.vers = new Map();
    this.now = now || (() => Date.now());
    this.seq = 0;
  }

  async list(dir = '') {
    const out = new Map();
    const add = (path, ext, at) => {
      if (!path.startsWith(`${dir}/`)) return;
      const [name, ...rest] = path.slice(dir.length + 1).split('/');
      const p = `${dir}/${name}`;
      if (rest.length) { if (!out.has(`${p}/`)) out.set(`${p}/`, { name, path: p }); return; }
      out.set(path + ext, { name: name.replace('.json', ''), ext, path, lastModified: at });
    };
    this.docs.forEach((d, p) => add(p, 'html', d.at));
    this.json.forEach((d, p) => add(p, 'json', 0));
    return [...out.values()];
  }

  async getHtml(path) { return this.docs.get(docPath(path))?.html ?? null; }

  async putHtml(path, html) { this.docs.set(docPath(path), { html, at: this.now() }); }

  async remove(path) { this.docs.delete(docPath(path)); }

  async getJson(path) {
    const j = this.json.get(path.endsWith('.json') ? path : `${path}.json`);
    return j === undefined ? null : structuredClone(j);
  }

  async putJson(path, json) { this.json.set(path.endsWith('.json') ? path : `${path}.json`, structuredClone(json)); }

  async versions(path) { return this.vers.get(docPath(path)) || []; }

  async createVersion(path, label) {
    const p = docPath(path);
    this.seq += 1;
    const v = { id: `v${this.seq}`, label, at: this.now(), html: this.docs.get(p)?.html };
    this.vers.set(p, [v, ...(this.vers.get(p) || [])]);
    return v;
  }

  async getVersion(path, { id }) { return (await this.versions(path)).find((v) => v.id === id)?.html ?? null; }

  async status(path) { const at = this.live.get(docPath(path)); return { preview: at || null, live: at || null }; }

  async preview() { /* nothing to do in memory */ }

  async publish(path) { this.live.set(docPath(path), new Date(this.now()).toISOString()); }

  async unpublish(path) { this.live.delete(docPath(path)); }

  async log() { return this.events; }

  async snapshots() { return this.snaps; }

  async addToSnapshot(name, title, paths) {
    const snap = this.snaps.find((s) => s.name === name);
    if (snap) snap.paths = [...new Set([...snap.paths, ...paths])];
    else this.snaps.push({ name, title, paths: [...paths] });
  }

  async exists(path) { return this.docs.has(docPath(path)) || Boolean(this.known?.has(path) || this.known?.has(docPath(path))); }

  async robots() { return (await this.publicGet('/robots.txt')).text; }

  async publicGet(path) { return this.pub[path] ?? { status: this.docs.has(docPath(path)) ? 200 : 404, text: '' }; }

  editUrl(path) { return `https://da.live/canvas#/${this.org}/${this.site}${path}`; }

  viewUrl(path) { return `https://main--${this.site}--${this.org}.aem.page${webPath(path)}`; }
}
