import { app, h, live, table, badge, button, busy, field, select, toast, plural, stat, confirm, pageLink, webPath } from './ui/ui.js';
import { findReferences, applyChange } from './core/impact.js';
import { docPath } from './core/page.js';

const NOTE = { navigation: 'warn', snapshot: 'warn', fragment: 'info', sheet: 'info' };
let state = { target: new URLSearchParams(window.location.search).get('page') || '', action: 'move', to: '' };

app({
  title: 'Impact Check',
  intro: 'See what points at a page or folder before you move, delete or unpublish it. Links and redirect are updated in one step.',
  setup(ctx) {
    const { site, client } = ctx;
    let refs = null;
    const list = h('datalist', { id: 'pages' }, site.pages.map((p) => h('option', { value: webPath(p.path) })));
    const target = h('input', { value: state.target, list: 'pages', size: 34, placeholder: '/pricing or /customer/*' });
    target.setAttribute('list', 'pages');
    const to = h('input', { value: state.to, size: 34 });
    to.setAttribute('list', 'pages');
    const toField = live(() => state.action === 'unpublish' ? null : field(state.action === 'move' ? 'New address' : 'Replacement page (optional)', to));
    const norm = () => (target.value.trim().endsWith('/*') ? target.value.trim() : docPath(target.value.trim()));
    const count = () => site.pages.filter((p) => (norm().endsWith('/*') ? p.path.startsWith(norm().slice(0, -1)) : p.path === norm())).length;
    const check = async () => {
      if (!target.value.trim() || !count()) throw new Error('Choose a page or folder that exists.');
      state = { ...state, target: target.value.trim(), to: to.value.trim() };
      refs = await findReferences(site, norm());
      out.update();
    };
    const apply = async () => {
      state.to = to.value.trim();
      if (state.action === 'move' && !state.to) throw new Error('Enter the new address.');
      const n = count();
      if (state.action === 'unpublish') {
        if (!await confirm(`Unpublish ${plural(n, 'page')}?`, `Visitors will get “not found”. ${plural(refs.length, 'reference')} will lead nowhere.`, 'Unpublish', true)) return;
        for (const p of site.pages.filter((x) => (norm().endsWith('/*') ? x.path.startsWith(norm().slice(0, -1)) : x.path === norm()))) await client.unpublish(p.path);
        toast('Unpublished. The documents are still in da.live.');
        return;
      }
      const links = refs.filter((r) => ['link', 'fragment', 'navigation', 'page setting'].includes(r.type));
      const what = [`${plural(n, 'page')} ${state.action === 'move' ? `will move to ${state.to}` : 'will be deleted'}.`,
        state.to ? `${plural(links.length, 'link')} on ${plural(new Set(links.map((l) => l.from)).size, 'page')} will be updated, and redirects added.` : `No replacement: ${plural(links.length, 'link')} will lead nowhere.`,
        `Nothing is published. For visitors the change starts when you publish the changed pages${state.to ? ' and the file “redirects”' : ''}.`, 'The run can be undone in the Agent Ledger; redirects stay and must be removed by hand.'];
      if (!await confirm(state.action === 'move' ? 'Move and update links?' : 'Delete?', what, state.action === 'move' ? 'Move' : 'Delete', state.action === 'delete')) return;
      const r = await ctx.change({ title: `${state.action === 'move' ? 'Move' : 'Delete'} ${state.target}`, skill: 'impact-check' }, (run) => applyChange(site, run, { action: state.action, target: norm(), to: state.to || undefined }));
      state = { ...state, target: state.action === 'move' ? state.to : '', to: '' };
      toast(`Done: ${plural(r.links, 'link')} updated on ${plural(r.pages, 'page')}, ${plural(r.redirects, 'redirect')} added.${r.redirects ? ' Publish “redirects” to switch them on.' : ''}`);
      await ctx.reload();
    };
    const out = live(() => {
      if (!refs) return h('p', { class: 'dim' }, `${plural(site.pages.length, 'page')} and ${plural(site.sheets.length, 'sheet')} loaded.`);
      const by = Object.groupBy(refs, (r) => r.type);
      return [
        h('div', { class: 'stats' }, stat(refs.length, 'references'), stat(new Set(refs.map((r) => r.from)).size, 'places'), Object.entries(by).map(([k, v]) => stat(v.length, k))),
        by.snapshot && h('p', null, badge('Check', 'warn'), ` “${by.snapshot[0].from}” is waiting to be published and still contains ${plural(by.snapshot.length, 'affected page')}. Snapshots are not changed.`),
        table({ rows: refs, key: (r) => `${r.from}${r.text}${r.to}`, none: 'Nothing points here. Safe to change.', columns: [
          { label: 'Where', get: (r) => r.from, cell: (r) => (r.type === 'snapshot' ? r.from : pageLink(ctx, r.from)) },
          { label: 'Kind', get: (r) => r.type, cell: (r) => badge(r.type, NOTE[r.type]) },
          { label: 'Text', get: (r) => r.text },
          { label: 'Points at', get: (r) => r.to, cell: (r) => r.href }] }),
        h('div', { class: 'bar' }, button({ move: 'Move and update links…', delete: 'Delete…', unpublish: 'Unpublish…' }[state.action], busy(apply), state.action === 'move' ? 'primary' : 'danger')),
      ];
    });
    const action = select([['move', 'Move or rename'], ['delete', 'Delete'], ['unpublish', 'Unpublish']], state.action, (v) => { state.action = v; toField.update(); out.update(); });
    if (state.target && count()) setTimeout(() => check().catch((e) => toast(e.message, true)));
    return [list, h('div', { class: 'bar' }, field('I want to', action), field('Page or folder', target), toField, button('Check', busy(check), 'primary')), out];
  },
});
