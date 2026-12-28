/* Impact Check: who points at a page or folder, and what a move or delete has to change. */
import { docPath, webPath, localTarget, Page, pool } from './page.js';

const NAV = /^\/(.*\/)?(nav|footer|header)[\w-]*$/;

const covers = (target, path) => (target.endsWith('/*') ? path.startsWith(target.slice(0, -1)) : path === docPath(target));

function linkType(page, link) {
  if (NAV.test(page.path)) return 'navigation';
  if (link.el.closest?.('div.fragment') || /\/fragments\//.test(link.href)) return 'fragment';
  return 'link';
}

/** `target` is a page ("/pricing") or a folder ("/customer/*"). */
export async function findReferences(site, target) {
  const { client } = site;
  const refs = [];
  site.pages.forEach((page) => {
    if (covers(target, page.path)) return; // pages that move together keep their links
    page.links.forEach((link) => {
      const to = localTarget(link.href, client);
      if (to && covers(target, to)) refs.push({ from: page.path, type: linkType(page, link), to, href: link.href, text: link.text });
    });
    Object.entries(page.meta).forEach(([key, value]) => {
      if (key === 'canonical' || !/^(\/|https?:)/.test(value)) return;
      const to = localTarget(value, client);
      if (to && covers(target, to)) refs.push({ from: page.path, type: 'page setting', to, href: value, text: key });
    });
  });
  site.sheets.forEach(({ path, json }) => {
    const tabs = Array.isArray(json.data) ? { data: json } : json;
    Object.entries(tabs).forEach(([tab, sheet]) => (Array.isArray(sheet?.data) ? sheet.data : []).forEach((row, i) => {
      Object.entries(row).forEach(([col, value]) => {
        const to = typeof value === 'string' && /^(\/|https?:)/.test(value) ? localTarget(value, client) : null;
        if (to && covers(target, to)) refs.push({ from: path.endsWith('.json') ? path : `${path}.json`, type: 'sheet', to, href: value, text: `${tab}, row ${i + 1}, ${col}` });
      });
    }));
  });
  (await client.snapshots().catch(() => [])).forEach((s) => s.paths.forEach((p) => {
    if (covers(target, p)) refs.push({ from: s.title || s.name, type: 'snapshot', to: p, href: webPath(p), text: 'waiting to be published' });
  }));
  return refs;
}

const movedPath = (from, to, path) => (from.endsWith('/*') ? `${to.replace(/\/\*?$/, '')}/${path.slice(from.length - 1)}` : docPath(to));

/** Rewrites an address but keeps host, query and anchor. */
export function rewriteHref(href, newPath) {
  const [, origin = '', , rest = ''] = href.match(/^(https?:\/\/[^/?#]+)?([^?#]*)(.*)$/);
  return `${origin}${webPath(newPath)}${rest}`;
}

function relink(page, client, map) {
  let n = 0;
  page.links.forEach(({ el, href }) => {
    const next = map(localTarget(href, client));
    if (next) { el.setAttribute('href', rewriteHref(href, next)); n += 1; }
  });
  Object.entries(page.meta).forEach(([key, value]) => {
    if (key === 'canonical' || !/^(\/|https?:)/.test(value)) return;
    const next = map(localTarget(value, client));
    if (next) { page.setMeta(key, rewriteHref(value, next)); n += 1; }
  });
  return n;
}

export async function addRedirects(client, pairs) {
  const sheet = (await client.getJson('/redirects.json', { strict: true })) || { ':type': 'sheet', data: [] };
  // A workbook with several tabs keeps its redirects in the default tab.
  const tab = Array.isArray(sheet.data) ? sheet : (sheet.default || sheet.redirects || sheet.data);
  if (!Array.isArray(tab?.data)) throw new Error('The redirects sheet has an unexpected layout. No redirect was added.');
  pairs.forEach(([from, to]) => {
    const Source = webPath(from);
    const Destination = webPath(to);
    // Redirects that ended at the old address go straight to the new one.
    tab.data.forEach((r) => { if (r.Destination === Source) r.Destination = Destination; });
    // A redirect away from an address that has a page again would hide the page.
    tab.data = tab.data.filter((r) => r.Source !== Source && r.Source !== Destination);
    tab.data.push({ Source, Destination });
  });
  tab.total = tab.data.length;
  tab.limit = tab.data.length;
  tab.offset = 0;
  await client.putJson('/redirects.json', sheet);
}

/**
 * Moves or deletes pages in one ledger run: links are updated first, then the page, then the redirect.
 * For a delete, `to` is the replacement page (optional: without it links stay and are reported).
 */
export async function applyChange(site, run, { action, target, to, redirect = true }) {
  const { client } = site;
  const affected = site.pages.filter((p) => covers(target, p.path));
  if (!affected.length) throw new Error(`Nothing found at ${target}`);
  const dest = (path) => (action === 'move' ? movedPath(target, to, path) : to && docPath(to));
  if (action === 'move') {
    for (const p of affected) {
      if (await client.getHtml(dest(p.path)) !== null) throw new Error(`${dest(p.path)} already exists`);
    }
  }
  if (action === 'delete' && to && covers(target, docPath(to))) throw new Error('The replacement is one of the deleted pages.');
  const map = (path) => (path && covers(target, path) ? dest(path) : null);
  const result = { links: 0, pages: 0, moved: 0, redirects: 0 };
  if (to) {
    const changed = [];
    site.pages.filter((p) => action === 'move' || !covers(target, p.path)).forEach((page) => {
      const copy = page.clone();
      const n = relink(copy, client, map);
      if (!n) return;
      changed.push({ path: page.path, html: copy.html, expected: page.fingerprint });
      result.links += n;
    });
    await run.writeAll(changed);
    result.pages = changed.length;
  }
  await pool(affected, 4, async (page) => {
    if (action === 'move') await run.write(dest(page.path), (await client.getHtml(page.path)));
    await run.remove(page.path);
    result.moved += 1;
  });
  if (redirect && to) {
    await addRedirects(client, affected.map((p) => [p.path, dest(p.path)]));
    result.redirects = affected.length;
  }
  return result;
}

/** All local links that lead nowhere. `known` can confirm addresses that are not authored pages. */
export function brokenLinks(site, known = () => false) {
  return site.pages.flatMap((page) => page.links.flatMap((link) => {
    const to = localTarget(link.href, site.client);
    if (!to || site.byPath.has(to) || /\.\w+$/.test(to) || known(to)) return [];
    return [{ from: page.path, to, href: link.href, text: link.text }];
  }));
}
export { Page };
