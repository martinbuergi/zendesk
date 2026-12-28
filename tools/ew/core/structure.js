/* Structure Assistant: pages with the same blocks → one schema → structured documents. */
import { Page, slug, esc } from './page.js';

const squash = (s) => (s || '').replace(/\s+/g, ' ').trim();
const camel = (s) => { const c = slug(s).replace(/-(.)/g, (_, x) => x.toUpperCase()); return /^\d/.test(c) ? `n${c}` : c || 'text'; };
const titleCase = (s) => s.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim();
const VALUE = /^[~<>$€£]?\s?\d[\d.,]*\s?(%|\+|x|k|m|b|M\+?|B\+?|K\+?|million|billion|hours?|minutes?|days?|seconds?|years?|\/.*)?\+?$/i;

/** Groups the pages of each folder that share at least three block types. */
export function findPatterns(pages, { min = 4 } = {}) {
  const folders = Map.groupBy(pages, (p) => p.path.slice(0, p.path.lastIndexOf('/')) || '/');
  return [...folders].filter(([, list]) => list.length >= min).map(([folder, list]) => {
    const count = new Map();
    list.forEach((p) => new Set(p.blocks.map((b) => b.name)).forEach((n) => count.set(n, (count.get(n) || 0) + 1)));
    const blocks = [...count].filter(([, n]) => n / list.length >= 0.5).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, share: n / list.length }));
    const fit = list.filter((p) => { const own = new Set(p.blocks.map((b) => b.name)); return blocks.filter((b) => own.has(b.name)).length >= Math.min(3, blocks.length); });
    return { folder, pages: fit, total: list.length, blocks };
  }).filter((g) => g.blocks.length >= 2 && g.pages.length >= min)
    .sort((a, b) => b.pages.length - a.pages.length);
}

const cellsOf = (block) => [...block.el.children].map((row) => [...row.children]);
const leafs = (el) => [...el.querySelectorAll('p,h1,h2,h3,h4,h5,h6')].map((x) => squash(x.textContent)).filter(Boolean);

/** How a block is used across all pages of the group decides the shape of its fields. */
function shapeOf(name, blocks) {
  const rows = blocks.flatMap(cellsOf);
  const two = rows.filter((r) => r.length === 2);
  if (rows.length && two.length / rows.length > 0.8) {
    const labelled = two.filter((r) => /^H\d$/.test(r[0].firstElementChild?.tagName || '')).length / two.length;
    if (labelled > 0.8) return 'pairs';
    if (two.filter((r) => VALUE.test(squash(r[0].textContent))).length / two.length > 0.4) return 'stats';
    if (/quote/.test(name)) return 'quotes';
    if (blocks.some((b) => b.el.children.length > 1)) return 'items';
  }
  return blocks.some((b) => b.el.querySelector('h1')) ? 'hero' : 'rich';
}

const richHtml = (els) => els.map((e) => e.innerHTML.replace(/\s+/g, ' ').trim()).join('');

function readBlock(shape, block) {
  const rows = cellsOf(block);
  const text = (el) => squash(el?.textContent);
  if (shape === 'pairs') return Object.fromEntries(rows.filter((r) => r.length > 1 && text(r[1])).map((r) => [camel(text(r[0])), text(r[1])]));
  if (shape === 'stats') return rows.filter((r) => r.length > 1).map((r) => ({ value: text(r[0]), label: text(r[1]) }));
  if (shape === 'quotes') return rows.map((r) => { const [author = '', ...role] = r[1] ? leafs(r[1]) : []; return { quote: text(r[0]), author: author || text(r[1]), role: role.join(', ') }; });
  if (shape === 'items') return rows.map((r) => ({ title: text(r[0]), text: text(r[1]) }));
  if (shape === 'hero') {
    const el = block.el;
    const img = [...el.querySelectorAll('img')].sort((a, b) => (b.getAttribute('alt') || '').length - (a.getAttribute('alt') || '').length)[0];
    const paragraphs = [...el.querySelectorAll('p')].filter((p) => !p.querySelector('a,img') && text(p));
    const cta = [...el.querySelectorAll('strong a, a strong')][0]?.closest('a');
    return { title: text(el.querySelector('h1')), intro: paragraphs.map(text).join('\n'), image: img?.getAttribute('src') || '', ctaLabel: text(cta), ctaLink: cta?.getAttribute('href') || '' };
  }
  return { body: richHtml(rows.flat()) };
}

const field = (type, title, extra = {}) => ({ type, title, ...extra });
const ITEM = {
  stats: { value: 'Value', label: 'Label' }, quotes: { quote: 'Quote', author: 'Author', role: 'Role' }, items: { title: 'Title', text: 'Text' },
};
const KEY = { stats: 'stats', quotes: 'quotes' };

export function proposeSchema(group, name) {
  const blocks = group.blocks.map((b) => {
    const all = group.pages.flatMap((p) => p.blocks.filter((x) => x.name === b.name));
    const shape = shapeOf(b.name, all);
    return { ...b, shape, key: KEY[shape] || { hero: 'hero', pairs: 'facts', rich: 'article' }[shape] || camel(b.name), all };
  });
  // Two blocks of the same shape need two names.
  blocks.forEach((b, i) => { if (blocks.findIndex((x) => x.key === b.key) !== i) b.key = camel(b.name); });
  const properties = {};
  const required = [];
  blocks.forEach((b) => {
    if (b.share > 0.9) required.push(b.key);
    if (ITEM[b.shape]) {
      properties[b.key] = field('array', titleCase(b.key), { items: field('object', titleCase(b.key).replace(/s$/, ''), { properties: Object.fromEntries(Object.entries(ITEM[b.shape]).map(([k, t]) => [k, field('string', t)])) }) });
    } else if (b.shape === 'pairs') {
      const keys = new Map();
      b.all.forEach((x) => cellsOf(x).forEach((r) => { if (r.length > 1) { const t = squash(r[0].textContent); keys.set(camel(t), [t, (keys.get(camel(t))?.[1] || 0) + 1]); } }));
      // Labels used on a few pages only stay in a free list, or the schema grows with every page.
      const common = [...keys].filter(([, [, n]]) => n / b.all.length >= 0.25);
      b.common = common.map(([k]) => k);
      properties[b.key] = field('object', 'Facts', { properties: { ...Object.fromEntries(common.map(([k, [t]]) => [k, field('string', t)])), more: field('array', 'More facts', { items: field('object', 'Fact', { properties: { label: field('string', 'Label'), value: field('string', 'Value') } }) }) } });
    } else if (b.shape === 'hero') {
      properties[b.key] = field('object', 'Hero', { required: ['title'], properties: { title: field('string', 'Title'), intro: field('string', 'Intro'), image: field('string', 'Image'), ctaLabel: field('string', 'Button label'), ctaLink: field('string', 'Button link') } });
    } else properties[b.key] = field('object', titleCase(b.key), { properties: { body: field('string', 'Body') } });
  });
  return { schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: slug(name), type: 'object', title: name, properties, required }, blocks };
}

export function convert(page, { schema, blocks }) {
  const data = {};
  const used = [];
  blocks.forEach((b) => {
    const own = page.blocks.filter((x) => x.name === b.name);
    if (!own.length) return;
    used.push(...own.map((x) => x.el));
    const parts = own.map((x) => readBlock(b.shape, x));
    if (Array.isArray(parts[0])) data[b.key] = parts.flat();
    else if (b.shape === 'rich') data[b.key] = { body: parts.map((p) => p.body).join('') };
    else if (b.shape === 'pairs') {
      const all = Object.assign({}, ...parts);
      const labels = new Map(own.flatMap((x) => cellsOf(x).filter((r) => r.length > 1).map((r) => [camel(squash(r[0].textContent)), squash(r[0].textContent)])));
      const more = Object.entries(all).filter(([k]) => !b.common.includes(k)).map(([k, value]) => ({ label: labels.get(k), value }));
      data[b.key] = { ...Object.fromEntries(Object.entries(all).filter(([k]) => b.common.includes(k))), ...(more.length && { more }) };
    } else [data[b.key]] = parts;
  });
  return { metadata: { schemaName: schema.$id, title: page.title }, data, ...coverage(page, data) };
}

/** Compares all text of the page with all text in the data, so nothing gets lost unnoticed. */
function coverage(page, data) {
  const bag = squash(JSON.stringify(data).replace(/<[^>]+>/g, ' ').replace(/\\[nt"]/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;|\u00a0/g, ' ')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const labels = new Set(page.blocks.flatMap((b) => cellsOf(b).filter((r) => r.length > 1 && /^H\d$/.test(r[0].firstElementChild?.tagName || '')).map((r) => squash(r[0].textContent))));
  const chunks = page.chunks.map((c) => c.text).filter((t) => !labels.has(t));
  const missing = chunks.filter((t) => { const n = t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); return n && !bag.includes(n); });
  const size = (l) => l.reduce((n, t) => n + t.length, 0);
  return { missing, coverage: size(chunks) ? Math.round(100 * (1 - size(missing) / size(chunks))) : 100 };
}

/** The document format of the da.live form editor: one block per object, linked by self://#name-n. */
export function toFormHtml({ metadata, data }) {
  const parts = [];
  let n = 0;
  const cell = (v) => (Array.isArray(v) ? `<ul>${v.map((x) => `<li>${x}</li>`).join('')}</ul>` : `<p>${v}</p>`);
  const block = (name, obj) => {
    const at = parts.push('') - 1;
    const rows = Object.entries(obj).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => {
      const ref = (o) => { n += 1; const id = `${slug(k)}-${n}`; block(`${slug(k)} ${id}`, o); return `self://#${id}`; };
      let val;
      if (Array.isArray(v)) val = v.map((x) => (typeof x === 'object' ? ref(x) : esc(x)));
      else val = typeof v === 'object' ? ref(v) : esc(v);
      return `<div><div><p>${k}</p></div><div>${cell(val)}</div></div>`;
    });
    parts[at] = `<div class="${name}">${rows.join('')}</div>`;
  };
  block('da-form', { title: metadata.title, 'x-schema-name': metadata.schemaName });
  block(metadata.schemaName, data);
  return `<body><header></header><main><div>${parts.join('')}</div></main><footer></footer></body>`;
}
export { Page };
