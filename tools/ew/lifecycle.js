import { app, h, live, table, badge, button, busy, field, select, toast, plural, stat, dialog, download, pageLink, tabs, confirm } from './ui/ui.js';
import { loadRules, saveRules, report, markReviewed, digest, day } from './core/lifecycle.js';

const TONE = { expired: 'bad', overdue: 'bad', 'due soon': 'warn', ok: 'good' };

app({
  title: 'Content Lifecycle',
  intro: 'Give pages an owner, a review rhythm and an end date. See what is out of date and act on it.',
  async setup(ctx) {
    const { client, site } = ctx;
    const data = await loadRules(client);
    const picked = new Set();
    let tab = 'pages'; let filter = 'open'; let owner = '';
    const rows = () => report(data, site.pages);
    const chosen = () => rows().filter((r) => picked.has(r.path));
    const act = (fn) => busy(async () => { if (!picked.size) throw new Error('Select pages first.'); await fn([...picked]); picked.clear(); view.update(); });

    const editPages = (paths) => {
      const o = h('input', { placeholder: 'Keep as is' }); const every = h('input', { type: 'number', min: 1, placeholder: 'Keep as is' }); const end = h('input', { type: 'date' });
      return dialog({ title: `Settings for ${plural(paths.length, 'page')}`, ok: 'Save', body: [field('Owner', o), field('Review every … days', every), field('Expires on', end)], onOk: async () => { paths.forEach((p) => { data.pages[p] = { ...data.pages[p], ...(o.value && { owner: o.value }), ...(every.value && { reviewEvery: Number(every.value) }), ...(end.value && { expires: end.value }) }; }); await saveRules(client, data); return true; } });
    };
    const retire = async (paths) => {
      if (paths.length > 1) throw new Error('Retire one page at a time: each needs its own replacement.');
      const q = new URLSearchParams(window.location.search); q.set('page', paths[0]);
      window.location.href = `impact.html?${q}`;
    };
    const editRule = (rule) => {
      const r = rule || { path: '', owner: '', reviewEvery: 180 };
      const f = { path: h('input', { value: r.path, placeholder: '/customer/*' }), owner: h('input', { value: r.owner }), every: h('input', { type: 'number', min: 1, value: String(r.reviewEvery || '') }), end: h('input', { type: 'date', value: r.expires || '' }) };
      return dialog({ title: rule ? 'Edit rule' : 'New rule', ok: 'Save', body: [field('Page or folder', f.path), field('Owner', f.owner), field('Review every … days', f.every), field('Expires on (optional)', f.end)], onOk: async () => {
        if (!f.path.value.startsWith('/')) throw new Error('The path starts with /');
        if (!rule) data.rules.push(r);
        Object.assign(r, { path: f.path.value.trim(), owner: f.owner.value.trim(), reviewEvery: Number(f.every.value) || 0, expires: f.end.value });
        await saveRules(client, data); view.update(); return true;
      } });
    };
    const digestView = () => {
      const list = digest(rows(), client);
      return list.map((d) => h('div', { class: 'card' }, h('div', { class: 'bar', style: 'margin-top:0' }, h('h3', { style: 'margin:0;flex:1' }, `${d.owner} (${d.count})`), button('Copy', busy(async () => { await navigator.clipboard.writeText(d.text); toast('Copied.'); })), button('Download', () => download(`review-${d.owner.toLowerCase().replace(/\W+/g, '-')}.txt`, d.text))), h('pre', { style: 'max-height:220px' }, d.text)));
    };
    const pagesView = () => {
      const all = rows();
      const n = (s) => all.filter((r) => r.state === s).length;
      const list = all.filter((r) => (filter === 'all' || (filter === 'open' ? ['expired', 'overdue', 'due soon'].includes(r.state) : r.state === filter)) && (!owner || r.owner === owner));
      return [
        h('div', { class: 'stats' }, stat(n('expired'), 'expired'), stat(n('overdue'), 'review overdue'), stat(n('due soon'), 'due in 30 days'), stat(n('no rule'), 'without a rule'), stat(n('ok'), 'up to date')),
        h('div', { class: 'bar' }, field('Show', select([['open', 'Needs a look'], ['no rule', 'Without a rule'], ['all', 'All pages']], filter, (v) => { filter = v; view.update(); })), field('Owner', select([['', 'Everyone'], ...new Set(all.map((r) => r.owner).filter(Boolean))], owner, (v) => { owner = v; view.update(); })),
          h('span', { class: 'push' }), button('Mark as reviewed', act(async (p) => { await markReviewed(client, data, p); toast(`${plural(p.length, 'page')} marked as reviewed.`); }), 'primary'),
          button('Ask for an update', act(() => ctx.ask(`Check these pages for outdated statements and propose updates. Change nothing yet.\n${chosen().map((r) => `- ${r.path} (last checked ${r.reviewed || 'unknown'})`).join('\n')}`))),
          button('Owner and dates…', act(editPages)),
          button('Unpublish…', act(async (p) => { if (await confirm(`Unpublish ${plural(p.length, 'page')}?`, 'Visitors will get “not found”. The documents stay in da.live.', 'Unpublish', true)) { for (const x of p) await client.unpublish(x); toast('Unpublished.'); } }), 'danger'),
          button('Retire with redirect…', act(retire), 'danger')),
        table({ rows: list, selected: picked, none: 'Nothing to do here.', columns: [
          { label: 'Page', get: (r) => r.title, cell: (r) => [pageLink(ctx, r.path, r.title), h('div', { class: 'dim small' }, r.path)] },
          { label: 'Owner', get: (r) => r.owner, cell: (r) => r.owner || h('span', { class: 'dim' }, 'nobody') },
          { label: 'Last checked', get: (r) => r.reviewed, cell: (r) => h('span', { class: 'nowrap' }, r.reviewed) },
          { label: 'Next', get: (r) => r.due, cell: (r) => h('span', { class: 'nowrap' }, r.expires ? `ends ${r.expires}` : r.due) },
          { label: 'State', get: (r) => r.late, cell: (r) => badge(r.late ? `${r.late} days late` : r.state, TONE[r.state]) }] })];
    };
    const view = live(() => [tabs([['pages', 'Pages'], ['rules', 'Rules'], ['digest', 'Reminders']], tab, (t) => { tab = t; view.update(); }),
      ...[{ pages: pagesView, digest: digestView, rules: () => [h('div', { class: 'bar' }, button('New rule', busy(() => editRule()), 'primary'), h('span', { class: 'dim' }, 'The most specific rule wins. Settings of a single page win over rules.')), table({ rows: data.rules, key: (r) => r.path, none: 'No rules yet.', onRow: editRule, columns: [{ label: 'Path', get: (r) => r.path }, { label: 'Owner', get: (r) => r.owner }, { label: 'Review every', get: (r) => r.reviewEvery, cell: (r) => (r.reviewEvery ? `${r.reviewEvery} days` : '') }, { label: 'Expires', get: (r) => r.expires || '' }] })] }[tab]()].flat()]);
    return view;
  },
});
export { day };
