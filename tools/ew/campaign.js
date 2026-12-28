import { app, h, live, table, badge, button, busy, field, toast, plural, dialog, stat, pageLink, confirm, empty, select } from './ui/ui.js';
import { loadCampaigns, saveCampaign, buildPlan, createDrafts, bundle, openCopy } from './core/campaign.js';
import { Page } from './core/page.js';

const TONE = { planned: '', drafted: 'info', 'in snapshot': 'good', 'exists already': 'warn' };

app({
  title: 'Campaign Workspace',
  intro: 'From a brief to a plan, drafts and one snapshot that goes live together.',
  async setup(ctx) {
    const { client, site } = ctx;
    const list = await loadCampaigns(client);
    let c = list.find((x) => x.id === ctx.campaign) || list[0];
    const root = client.demo ? '/campaigns' : '/drafts/ew-suite/campaigns';
    const brief = async () => {
      const i = { name: h('input'), goal: h('textarea', { rows: 2 }), audience: h('input'), date: h('input', { type: 'date' }), cta: h('input', { value: 'Get started' }), ctaLink: h('input', { value: '/register' }) };
      const plan = await dialog({ title: 'New campaign', ok: 'Create plan', body: [field('Name', i.name), field('Goal, in one sentence', i.goal), field('Audience', i.audience), field('Goes live on', i.date), field('Button', i.cta), field('Button link', i.ctaLink)], onOk: () => {
        const b = Object.fromEntries(Object.entries(i).map(([k, el]) => [k, el.value.trim()]));
        if (!b.name || !b.goal || !b.audience || !b.date) throw new Error('Name, goal, audience and date are needed.');
        const p = buildPlan(site, b, root);
        if (list.some((x) => x.id === p.id)) throw new Error('A campaign with this name exists.');
        return p;
      } });
      if (plan) { await saveCampaign(client, plan); ctx.campaign = plan.id; await ctx.reload(); }
    };
    if (!c) return empty(h('p', null, 'No campaigns yet.'), button('New campaign', busy(brief), 'primary'));
    // Copy still to be written, per drafted page.
    const todo = new Map();
    for (const i of c.items) if (i.kind !== 'update' && i.status !== 'planned') { const html = await client.getHtml(i.path); if (html) todo.set(i.path, openCopy(new Page(i.path, html))); }
    const today = new Date().toISOString().slice(0, 10);
    const write = () => ctx.ask(`Write the open copy for the campaign “${c.name}”.\nGoal: ${c.goal}\nAudience: ${c.audience}\nReplace each “[To write: …]” on these pages. Use only facts from this site. Show me the text before saving.\n${[...todo].filter(([, t]) => t.length).map(([p, t]) => `- ${p}: ${t.join('; ')}`).join('\n')}`);
    const planned = () => c.items.filter((i) => i.status === 'planned');
    const gaps = [...todo.values()].flat().length;
    const view = live(() => [
      h('div', { class: 'bar' }, list.length > 1 && field('Campaign', select(list.map((x) => [x.id, x.name]), c.id, (v) => { ctx.campaign = v; ctx.reload(); })), button('New campaign', busy(brief))),
      h('div', { class: 'card' }, h('h2', null, c.name), h('p', null, c.goal), h('p', { class: 'dim' }, `For ${c.audience} · goes live ${c.date} · snapshot ${c.snapshot}`)),
      h('div', { class: 'stats' }, stat(`${c.items.length - planned().length} of ${c.items.length}`, 'drafted'), stat(gaps, 'texts to write'), stat(c.items.filter((i) => i.status === 'in snapshot').length, 'in the snapshot'), stat(Math.max(0, Math.ceil((new Date(c.date) - Date.now()) / 864e5)), 'days to go')),
      h('div', { class: 'bar' }, h('span', { class: 'push' }),
        planned().length > 0 && button('Create drafts…', busy(async () => {
          const up = planned().filter((i) => i.kind === 'update').length;
          if (!await confirm('Create drafts?', [`${plural(planned().length - up, 'new page')} from the brief. Missing texts are marked “To write”.`, up ? `The teaser is added to ${plural(up, 'existing page')}. They are saved, not published.` : ''], 'Create drafts')) return;
          await ctx.change({ title: `Drafts for “${c.name}”`, skill: 'campaign-workspace' }, (run) => createDrafts(site, run, c)); toast('Drafts created.'); await ctx.reload();
        }), 'primary'),
        gaps > 0 && button('Ask the assistant to write', busy(write)),
        !planned().length && button('Put in snapshot…', busy(async () => { if (!await confirm('Preview and add to the snapshot?', [`${plural(c.items.length, 'page')} will be previewed and added to “${c.snapshot}”. Nothing goes live until the snapshot is published.`, gaps ? `${plural(gaps, 'text')} still to write.` : ''], 'Add to snapshot')) return; await bundle(client, c); toast('In the snapshot. Request publishing from there.'); await ctx.reload(); }), gaps ? '' : 'primary')),
      table({ rows: c.items.toSorted((a, b) => a.due.localeCompare(b.due)), columns: [
        { label: 'Page', get: (i) => i.title, cell: (i) => [i.status === 'planned' && i.kind !== 'update' ? h('b', null, i.title) : pageLink(ctx, i.path, i.title), h('div', { class: 'dim small' }, i.path)] },
        { label: 'Kind', get: (i) => i.kind, cell: (i) => ({ page: 'New page', fragment: 'New teaser', update: 'Update' }[i.kind]) }, { label: 'Why', cell: (i) => h('span', { class: 'dim' }, i.note) },
        { label: 'To write', num: true, get: (i) => todo.get(i.path)?.length || 0 },
        { label: 'Ready by', get: (i) => i.due, cell: (i) => h('span', { class: 'nowrap' }, i.due, ' ', i.due < today && i.status === 'planned' ? badge('late', 'bad') : '') }, { label: 'Status', get: (i) => i.status, cell: (i) => badge(i.status, TONE[i.status]) },
        { label: '', cell: (i) => i.status === 'planned' && button('Remove', busy(async () => { c.items = c.items.filter((x) => x !== i); await saveCampaign(client, c); view.update(); }), 'plain') }] }),
    ]);
    return view;
  },
});
