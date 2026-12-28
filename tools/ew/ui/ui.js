/* Small UI kit: element helper, table, dialogs, and the start-up shared by all apps. */
import { LiveClient } from '../core/client.js';
import { loadSite, webPath } from '../core/page.js';
import { startRun } from '../core/ledger.js';

/** h('p', { class: 'dim', onclick }, 'text', node, [nodes]) – text is never parsed as HTML. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  Object.entries(props || {}).forEach(([k, v]) => {
    if (v === undefined || v === null || v === false) return;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v);
  });
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** A part of the page that can redraw itself without touching the rest (keeps focus in filters). */
export function live(draw) {
  const el = h('div');
  el.update = () => { el.replaceChildren(...[draw()].flat(4).filter(Boolean)); return el; };
  return el.update();
}

export const badge = (text, tone = '') => h('span', { class: `badge ${tone}` }, text);
export const stat = (value, label) => h('div', { class: 'stat' }, h('b', null, String(value)), h('span', null, label));
export const empty = (...text) => h('div', { class: 'empty' }, ...text);
export const field = (label, input) => h('label', { class: 'field' }, label, input);
export const button = (label, onclick, cls = '', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, label);
export const select = (options, value, onchange) => {
  const el = h('select', { onchange: (e) => onchange?.(e.target.value) }, options.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v }, t); }));
  el.value = value ?? '';
  return el;
};
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const when = (t) => (t ? new Date(t).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export function toast(text, bad = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: `toast ${bad ? 'bad' : ''}`, role: bad ? 'alert' : 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 9000 : 4500);
}

/** A message that stays until `close`: for work that takes longer than a moment. */
export function working(text) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t);
  return { say: (x) => { t.textContent = x; }, close: () => t.remove() };
}

/** Runs an async handler with the button disabled, and shows errors instead of losing them. */
export const busy = (fn) => async (e) => {
  const b = e?.currentTarget;
  if (b) b.disabled = true;
  try { return await fn(e); } catch (err) { toast(err.message, true); return undefined; } finally { if (b) b.disabled = false; }
};

/** Resolves with the result of `onOk`, or null when closed. */
export function dialog({ title, body, ok = 'OK', danger = false, wide = false, onOk = () => true, cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    let result = null;
    const d = h('dialog', { class: wide ? 'wide' : '', onclose: () => { d.remove(); resolve(result); } },
      h('h2', null, title), body,
      h('div', { class: 'actions' }, cancel && button(cancel, () => d.close()), ok && button(ok, busy(async () => { result = await onOk(); if (result !== false) d.close(); else result = null; }), danger ? 'danger' : 'primary')));
    document.body.append(d);
    d.showModal();
  });
}
export const confirm = (title, text, ok, danger) => dialog({ title, body: [text].flat().map((t) => (typeof t === 'string' ? h('p', null, t) : t)), ok, danger });

/**
 * columns: [{ label, get(row) → sort value, cell(row) → node, num }]. `selected` is a Set of row keys.
 */
export function table({ columns, rows, key = (r) => r.path, selected, onSelect, onRow, none = 'Nothing here.', page = 60 }) {
  if (!rows.length) return empty(none);
  let sort = null;
  let shown = page;
  const box = h('div', { class: 'table' });
  const draw = () => {
    const list = sort ? [...rows].sort((a, b) => { const [x, y] = [sort.col.get(a), sort.col.get(b)]; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))) * sort.dir; }) : rows;
    const pick = (r, on) => { if (on) selected.add(key(r)); else selected.delete(key(r)); onSelect?.(); };
    const all = selected && h('input', { type: 'checkbox', 'aria-label': 'Select all', checked: rows.every((r) => selected.has(key(r))), onchange: (e) => { rows.forEach((r) => pick(r, e.target.checked)); draw(); } });
    box.replaceChildren(h('table', null,
      h('thead', null, h('tr', null, selected && h('th', null, all), columns.map((c) => h('th', { class: c.num ? 'num' : '', 'aria-sort': sort?.col === c ? (sort.dir > 0 ? 'ascending' : 'descending') : null }, c.get
        ? h('button', { type: 'button', onclick: () => { sort = { col: c, dir: sort?.col === c ? -sort.dir : 1 }; draw(); } }, c.label, sort?.col === c ? (sort.dir > 0 ? ' ↑' : ' ↓') : '') : c.label)))),
      h('tbody', null, list.slice(0, shown).map((r) => h('tr', { class: onRow ? 'click' : '', onclick: onRow && ((e) => { if (!e.target.closest('input,button,a')) onRow(r); }) },
        selected && h('td', null, h('input', { type: 'checkbox', 'aria-label': `Select ${key(r)}`, checked: selected.has(key(r)), onchange: (e) => pick(r, e.target.checked) })),
        columns.map((c) => h('td', { class: c.num ? 'num' : '' }, c.cell ? c.cell(r) : String(c.get(r) ?? ''))))))),
    list.length > shown ? h('p', { style: 'text-align:center;margin:10px' }, button(`Show more (${list.length - shown} left)`, () => { shown += page; draw(); })) : '');
  };
  draw();
  return box;
}

export function tabs(names, current, onpick) {
  return h('div', { class: 'tabs', role: 'tablist' }, names.map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === current), onclick: () => onpick(id) }, label)));
}

/** One value over time. Values are also in the tooltip and in a table for screen readers. */
export function trend(points, unit) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = (t, a, text) => { const e = document.createElementNS(NS, t); Object.entries(a).forEach(([k, v]) => e.setAttribute(k, v)); if (text) e.textContent = text; return e; };
  const W = 900; const H = 150;
  const vals = points.map((p) => p.value);
  const lo = Math.max(0, Math.min(...vals) - 8); const hi = Math.min(100, Math.max(...vals) + 8);
  const x = (i) => 34 + (i * (W - 80)) / Math.max(1, points.length - 1);
  const y = (v) => 14 + (H - 44) * (1 - (v - lo) / (hi - lo || 1));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'trend', role: 'img', 'aria-label': `${unit}: ${points.map((p) => `${p.label} ${p.value}`).join(', ')}` });
  [lo, hi].forEach((v) => svg.append(s('line', { x1: 30, x2: W - 30, y1: y(v), y2: y(v), stroke: 'var(--line)' }), s('text', { x: 22, y: y(v) + 4, 'text-anchor': 'end' }, String(Math.round(v)))));
  svg.append(s('polyline', { points: points.map((p, i) => `${x(i)},${y(p.value)}`).join(' '), fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2 }));
  points.forEach((p, i) => {
    const g = s('g', {});
    g.append(s('title', {}, `${p.label}: ${p.value} ${unit}`), s('circle', { cx: x(i), cy: y(p.value), r: 16, fill: 'transparent' }), s('circle', { cx: x(i), cy: y(p.value), r: 4.5, fill: 'var(--accent)', stroke: 'var(--bg)', 'stroke-width': 2 }));
    svg.append(g, s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, p.label));
    if (i === points.length - 1) svg.append(s('text', { x: x(i) + 10, y: y(p.value) + 4, style: 'font-weight:700;fill:var(--text)' }, String(p.value)));
  });
  return svg;
}

export function download(name, text, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const SDK = 'https://da.live/nx/utils/sdk.js';

async function connect() {
  if (new URLSearchParams(window.location.search).has('demo')) {
    const { createDemo } = await import('../demo/demo.js');
    return { client: await createDemo(), actions: null };
  }
  if (window.parent === window) return null;
  const { default: ready } = await import(SDK);
  const { context, token, actions, capabilities } = await ready;
  const org = context.org;
  const site = context.site || context.repo;
  const user = await fetch('https://ims-na1.adobelogin.com/ims/profile/v1', { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => (r.ok ? r.json() : {})).then((p) => p.displayName || p.name || '').catch(() => '');
  return { client: new LiveClient({ org, site, user, fetch: actions.daFetch }), actions, capabilities };
}

const href = (tool) => `${tool}.html${window.location.search}`;

/** `setup(ctx)` returns the content. It runs again after every reload of the site. */
export async function app({ title, intro, needs = 'site', setup }) {
  document.title = title;
  document.documentElement.lang = 'en';
  const root = h('main');
  document.body.append(root);
  const body = h('div');
  const side = h('div', { class: 'bar', style: 'margin:0' });
  root.append(h('div', { class: 'top' }, h('div', null, h('h1', null, title), h('p', { class: 'intro' }, intro)), side), body);
  let link;
  try { link = await connect(); } catch (e) { body.append(empty(`Could not connect to da.live: ${e.message}`)); return; }
  if (!link) {
    body.append(empty(h('p', null, 'Open this app from da.live to work with your site.'), h('a', { href: '?demo=1' }, 'Try it with demo data')));
    return;
  }
  const { client } = link;
  const key = `ew-folder-${client.org}-${client.site}`;
  const ctx = { ...link, client, body, root: client.demo ? '/' : localStorage.getItem(key) || '/' };
  if (client.demo) side.append(badge(`Demo data · pages copied ${client.takenAt}`, 'info'));
  else if (needs === 'site') {
    const folder = h('input', { value: ctx.root, size: 18, spellcheck: false });
    side.append(field('Folder', folder), button('Load', busy(async () => { ctx.root = `/${folder.value.replace(/^\/|\/?\*?$/g, '')}`; localStorage.setItem(key, ctx.root); await ctx.reload(); })));
  }

  /** Hands work to the workspace assistant. In demo mode shows the prompt instead of sending it. */
  ctx.ask = async (prompt) => {
    if (link.actions?.setPrompt) { link.actions.setPrompt(prompt); toast('The prompt is in the chat. Check it, then send it.'); return; }
    await dialog({ title: 'Prompt for the assistant', body: [h('p', { class: 'dim' }, 'In Experience Workspace this goes into the chat. Demo mode has no assistant.'), h('pre', null, prompt)], ok: 'Close', cancel: null });
  };
  /** Runs changes as one ledger run, so that they can be undone together. */
  ctx.change = async (info, fn) => {
    const note = working('Saving…');
    try {
      const run = await startRun(client, { kind: 'tool', ...info });
      run.onPage = (n) => note.say(`Saving… ${n} ${n === 1 ? 'page' : 'pages'} done.`);
      try { return await fn(run); } finally { await run.finish(); }
    } finally { note.close(); }
  };
  ctx.undoLink = () => h('a', { href: href('ledger') }, 'Agent Ledger');
  ctx.reload = async () => {
    const bar = h('progress', { max: 1, value: 0 });
    const text = h('p', null, 'Reading pages…');
    body.replaceChildren(h('div', { class: 'progress' }, bar, text));
    try {
      if (needs === 'site') {
        ctx.site = await loadSite(client, { root: ctx.root, onProgress: (n, all) => { bar.max = all; bar.value = n; text.textContent = `Reading ${n} of ${all} files…`; } });
        if (!ctx.site.pages.length) { body.replaceChildren(empty(`No pages found in ${ctx.root}.`)); return; }
      }
      body.replaceChildren(...[await setup(ctx)].flat(4).filter(Boolean));
    } catch (e) { body.replaceChildren(empty(e.message)); console.error(e); } // eslint-disable-line no-console
  };
  await ctx.reload();
  window.ewReady = true;
}

export const pageLink = (ctx, path, text) => h('a', { href: ctx.client.editUrl(path), target: '_blank', rel: 'noopener' }, text || webPath(path));
export { webPath };
