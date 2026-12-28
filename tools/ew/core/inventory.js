/* Site Inventory: one row per page, filters, export, bulk edit of page settings. */
import { matches, localTarget, webPath } from './page.js';
import { STORE } from './client.js';

const FILE = `${STORE}/inventory-views.json`;
export const loadViews = async (client) => (await client.getJson(FILE)) || [];
export const saveViews = (client, views) => client.putJson(FILE, views);

export function buildRows(site) {
  const incoming = new Map();
  site.pages.forEach((p) => new Set(p.links.map((l) => localTarget(l.href, site.client))).forEach((to) => {
    if (to && to !== p.path) incoming.set(to, (incoming.get(to) || 0) + 1);
  }));
  return site.pages.map((p) => ({
    path: p.path,
    title: p.title,
    description: p.description,
    meta: p.meta,
    blocks: [...new Set(p.blocks.map((b) => b.name))],
    words: p.words,
    images: p.images.length,
    noAlt: p.images.filter((i) => !i.alt).length,
    incoming: incoming.get(p.path) || 0,
    modified: p.info.lastModified ? new Date(p.info.lastModified).toISOString().slice(0, 10) : '',
  }));
}

export function filterRows(rows, f) {
  const q = (f.text || '').toLowerCase();
  return rows.filter((r) => (!f.path || matches(f.path, r.path))
    && (!q || `${r.path} ${r.title} ${r.description}`.toLowerCase().includes(q))
    && (!f.block || r.blocks.includes(f.block))
    && (!f.metaKey || (f.metaValue === '(empty)' ? !r.meta[f.metaKey] : !f.metaValue ? Boolean(r.meta[f.metaKey]) : r.meta[f.metaKey] === f.metaValue))
    && (!f.issue || { 'no description': !r.description, 'no incoming links': !r.incoming, 'images without alternative text': r.noAlt > 0, 'under 150 words': r.words < 150 }[f.issue]));
}

export const metaKeys = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r.meta)))].sort();

// A cell that starts like a formula would run in a spreadsheet: prefix it.
const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function toCsv(rows) {
  const keys = metaKeys(rows).filter((k) => !['title', 'description', 'json-ld'].includes(k));
  const head = ['Address', 'Title', 'Description', 'Blocks', 'Words', 'Images', 'Images without alt', 'Incoming links', 'Changed', ...keys];
  return [head, ...rows.map((r) => [webPath(r.path), r.title, r.description, r.blocks.join(' '), r.words, r.images, r.noAlt, r.incoming, r.modified, ...keys.map((k) => r.meta[k])])]
    .map((line) => line.map(cell).join(',')).join('\n');
}

export async function bulkMeta(site, run, paths, key, value) {
  const items = paths.map((path) => site.byPath.get(path)).filter((page) => (page.meta[key] || '') !== value).map((page) => {
    const copy = page.clone();
    copy.setMeta(key, value);
    return { path: page.path, html: copy.html, expected: page.fingerprint };
  });
  await run.writeAll(items);
  return items.length;
}
