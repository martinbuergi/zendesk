import { app, h, live, table, badge, button, busy, field, toast, plural, dialog, stat, pageLink, tabs, empty } from './ui/ui.js';
import { findPatterns, proposeSchema, convert, toFormHtml } from './core/structure.js';

const SHAPE = { hero: 'title, intro, image, button', pairs: 'labels and values', stats: 'number and label', quotes: 'quote, author, role', items: 'title and text', rich: 'formatted text' };

app({
  title: 'Structure Assistant',
  intro: 'Finds pages built the same way, proposes one schema for them, and converts them to structured content. The original pages stay.',
  async setup(ctx) {
    const { client, site } = ctx;
    const groups = findPatterns(site.pages);
    if (!groups.length) return empty('No folder has four or more pages with the same blocks.');
    let g = groups[0]; let name; let model; let docs; let cur; let tab = 'fields';
    const pick = (group) => { g = group; name = `${g.folder.split('/').pop() || 'page'}-story`.replace('customer-story-story', 'customer-story'); model = proposeSchema(g, name); docs = g.pages.map((p) => ({ page: p, path: p.path, ...convert(p, model) })); cur = null; };
    pick(g);
    const target = h('input', { value: client.demo ? '/structured-content/customers' : '/drafts/ew-suite/structured', size: 34 });
    const save = async () => {
      const picked = docs.filter((d) => sel.has(d.path));
      if (!picked.length) throw new Error('Select pages to convert.');
      const low = picked.filter((d) => d.coverage < 95).length;
      const ok = await dialog({ title: `Convert ${plural(picked.length, 'page')}?`, ok: 'Convert', body: [h('p', null, `New documents go to ${target.value}. The original pages are not changed.`), low > 0 && h('p', null, badge('Check', 'warn'), ` ${plural(low, 'page')} would lose more than 5% of the text.`), h('p', null, 'The schema is offered as a file. Add it in the Schema Editor so that the form editor can open the documents.')] });
      if (!ok) return;
      await ctx.change({ title: `Convert ${plural(picked.length, 'page')} to “${name}”`, skill: 'structure-assistant' }, async (run) => { for (const d of picked) { const path = `${target.value.replace(/\/$/, '')}/${d.path.split('/').pop()}`; if (await client.getHtml(path) !== null) throw new Error(`${path} already exists.`); await run.write(path, toFormHtml(d)); } });
      toast(`${plural(picked.length, 'structured document')} created.`); sel.clear(); view.update();
    };
    const sel = new Set();
    const pageHtml = (page) => { const d = h('div', { class: 'card', style: 'max-height:520px;overflow:auto;margin:0' }); page.chunks.forEach((c) => d.append(h(/^h[1-6]$/.test(c.tag) ? 'h3' : 'p', cur.missing.includes(c.text) ? { class: 'bad' } : null, cur.missing.includes(c.text) ? h('mark', null, c.text) : c.text))); return d; };
    const fields = (props, depth = 0) => Object.entries(props).flatMap(([k, p]) => [{ k, p, depth }, ...fields(p.items?.properties || p.properties || {}, depth + 1)]);
    const view = live(() => [
      groups.length > 1 && table({ rows: groups, key: (x) => x.folder, onRow: (x) => { pick(x); sel.clear(); view.update(); }, columns: [{ label: 'Folder', get: (x) => x.folder }, { label: 'Pages alike', num: true, get: (x) => x.pages.length }, { label: 'Shared blocks', cell: (x) => x.blocks.map((b) => b.name).join(', ') }] }),
      h('h2', null, `${g.folder}: ${plural(g.pages.length, 'page')} share ${plural(g.blocks.length, 'block')}`),
      h('div', { class: 'stats' }, model.blocks.map((b) => stat(`${Math.round(b.share * 100)}%`, `${b.name}: ${SHAPE[b.shape]}`))),
      tabs([['fields', 'Proposed schema'], ['json', 'JSON Schema'], ['convert', 'Convert pages']], tab, (t) => { tab = t; cur = null; view.update(); }),
      tab === 'fields' && table({ rows: fields(model.schema.properties), key: (f) => `${f.depth}${f.k}${f.p.title}`, columns: [{ label: 'Field', cell: (f) => h('span', { style: `padding-left:${f.depth * 22}px` }, f.depth ? f.p.title : h('b', null, f.p.title)) }, { label: 'Name in the data', cell: (f) => h('code', null, f.k) }, { label: 'Kind', cell: (f) => ({ string: 'text', array: 'list', object: 'group' }[f.p.type]) }, { label: '', cell: (f) => (model.schema.required.includes(f.k) && !f.depth ? badge('on nearly all pages', 'info') : '') }] }),
      tab === 'json' && h('div', null, h('div', { class: 'bar' }, h('span', { class: 'dim' }, 'Paste this into the Schema Editor.'), button('Copy', busy(async () => { await navigator.clipboard.writeText(JSON.stringify(model.schema, null, 2)); toast('Copied.'); }))), h('pre', null, JSON.stringify(model.schema, null, 2))),
      tab === 'convert' && !cur && h('div', null, h('div', { class: 'bar' }, field('Save to', target), button('Convert selected…', busy(save), 'primary'), h('span', { class: 'dim' }, 'Click a page to compare.')),
        table({ rows: docs.toSorted((a, b) => a.coverage - b.coverage), selected: sel, onRow: (d) => { cur = d; view.update(); }, columns: [{ label: 'Page', get: (d) => d.page.title, cell: (d) => [h('b', null, d.page.title), h('div', { class: 'dim small' }, d.path)] }, { label: 'Text kept', num: true, get: (d) => d.coverage, cell: (d) => badge(`${d.coverage}%`, d.coverage >= 99 ? 'good' : d.coverage >= 95 ? 'info' : 'warn') }, { label: 'Not covered', cell: (d) => h('span', { class: 'dim' }, d.missing.slice(0, 3).map((m) => m.slice(0, 60)).join(' · ')) }] })),
      cur && h('div', null, h('div', { class: 'bar' }, button('← All pages', () => { cur = null; view.update(); }), h('b', null, cur.page.title), badge(`${cur.coverage}% of the text kept`, cur.coverage >= 95 ? 'good' : 'warn'), pageLink(ctx, cur.path, 'Open page')), h('div', { class: 'cols' }, h('div', null, h('h3', null, 'Page (not covered text is marked)'), pageHtml(cur.page)), h('div', null, h('h3', null, 'Structured data'), h('pre', null, JSON.stringify({ metadata: cur.metadata, data: cur.data }, null, 2))))),
    ]);
    return view;
  },
});
