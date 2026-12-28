import { app, h, live, table, badge, button, busy, field, select, toast, plural, dialog, pageLink, download } from './ui/ui.js';
import { buildRows, filterRows, toCsv, bulkMeta, loadViews, saveViews, metaKeys } from './core/inventory.js';

app({
  title: 'Site Inventory',
  intro: 'All pages in one table. Filter, save the view, export it, or change a setting on many pages at once.',
  async setup(ctx) {
    const { client, site } = ctx;
    const rows = buildRows(site); const keys = metaKeys(rows); const blocks = [...new Set(rows.flatMap((r) => r.blocks))].sort();
    let views = await loadViews(client);
    const f = ctx.filter ||= {}; const picked = new Set();
    const text = h('input', { type: 'search', value: f.text || '', placeholder: 'Title, address, description', size: 26, oninput: (e) => { f.text = e.target.value; result.update(); } });
    const path = h('input', { value: f.path || '', placeholder: '/customer/*', size: 16, oninput: (e) => { f.path = e.target.value; result.update(); } });
    const list = () => filterRows(rows, f);
    const bulk = async () => {
      if (!picked.size) throw new Error('Select pages first.');
      const paths = [...picked]; const key = h('input', { value: f.metaKey || '' }); key.setAttribute('list', 'keys'); const value = h('input');
      const n = await dialog({ title: `Change a setting on ${plural(paths.length, 'page')}`, ok: 'Change', body: [h('datalist', { id: 'keys' }, keys.filter((k) => k !== 'json-ld').map((k) => h('option', { value: k }))), field('Setting', key), field('New value (empty removes the setting)', value), h('p', { class: 'dim' }, 'Pages are saved, not published. You can undo it in the Agent Ledger.')], onOk: async () => { const k = key.value.trim().toLowerCase(); if (!/^[a-z][a-z0-9:-]*$/.test(k)) throw new Error('Use letters, digits and - for the setting name.'); return String(await ctx.change({ title: `Set ${k} to “${value.value.trim()}”`, skill: 'site-inventory' }, (run) => bulkMeta(site, run, paths, k, value.value.trim()))); } });
      if (n) { toast(`${plural(Number(n), 'page')} changed, ${paths.length - Number(n)} already had this value.`); await ctx.reload(); }
    };
    const set = (k) => (v) => { f[k] = v; if (k === 'metaKey') f.metaValue = ''; bar.update(); result.update(); };
    const bar = live(() => h('div', { class: 'bar' }, field('Search', text), field('Folder', path), field('Contains block', select([['', 'Any'], ...blocks], f.block, set('block'))), field('Setting', select([['', 'Any'], ...keys], f.metaKey, set('metaKey'))),
      f.metaKey && field('Value', select([['', 'Has a value'], '(empty)', ...[...new Set(rows.map((r) => r.meta[f.metaKey]).filter(Boolean))].sort().slice(0, 100).map((v) => [v, v.slice(0, 40)])], f.metaValue, set('metaValue'))),
      field('Issue', select([['', 'Any'], 'no description', 'no incoming links', 'images without alternative text', 'under 150 words'], f.issue, set('issue'))),
      button('Clear', () => { Object.keys(f).forEach((k) => delete f[k]); text.value = ''; path.value = ''; bar.update(); result.update(); }, 'plain')));
    const saved = live(() => views.length > 0 && h('div', { class: 'bar' }, h('span', { class: 'dim' }, 'Saved views'), views.map((v) => button(v.name, () => { Object.keys(f).forEach((k) => delete f[k]); Object.assign(f, v.filter); text.value = f.text || ''; path.value = f.path || ''; bar.update(); result.update(); }))));
    const result = live(() => { const l = list(); picked.forEach((p) => { if (!l.some((r) => r.path === p)) picked.delete(p); }); return [
      h('div', { class: 'bar' }, h('b', null, `${l.length} of ${plural(rows.length, 'page')}`), h('span', { class: 'push' }), button('Save view', busy(async () => { const name = h('input'); const ok = await dialog({ title: 'Save this view', ok: 'Save', body: field('Name', name), onOk: () => name.value.trim() }); if (ok) { views = [...views.filter((v) => v.name !== ok), { name: ok, filter: { ...f } }]; await saveViews(client, views); saved.update(); } })), button('Export CSV', () => download('site-inventory.csv', `\ufeff${toCsv(l)}`, 'text/csv')), button('Change setting…', busy(bulk), 'primary')),
      table({ rows: l, selected: picked, none: 'No page matches.', columns: [
        { label: 'Page', get: (r) => r.title, cell: (r) => [pageLink(ctx, r.path, r.title), h('div', { class: 'dim small' }, r.path)] }, { label: 'Blocks', cell: (r) => h('span', { class: 'dim small' }, r.blocks.slice(0, 5).join(', '), r.blocks.length > 5 ? ` +${r.blocks.length - 5}` : '') },
        ...(f.metaKey ? [{ label: f.metaKey, get: (r) => r.meta[f.metaKey] || '', cell: (r) => (r.meta[f.metaKey] || '').slice(0, 60) }] : []),
        { label: 'Words', num: true, get: (r) => r.words }, { label: 'Links here', num: true, get: (r) => r.incoming, cell: (r) => (r.incoming ? String(r.incoming) : badge('none', 'warn')) }, { label: 'No alt', num: true, get: (r) => r.noAlt }, { label: 'Changed', get: (r) => r.modified, cell: (r) => h('span', { class: 'nowrap' }, r.modified) }] })]; });
    return [saved, bar, result];
  },
});
