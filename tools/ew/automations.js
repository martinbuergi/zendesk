import { app, h, live, table, badge, button, busy, field, select, toast, plural, dialog, tabs, when, pageLink, stat } from './ui/ui.js';
import { loadRules, saveRules, loadResults, saveResults, processEvents, runRule, CHECKS, EVENTS } from './core/automations.js';
import { matches } from './core/page.js';
import { newId } from './core/ledger.js';

const TONE = { passed: 'good', 'to review': 'warn', failed: 'bad', 'waiting for assistant': 'info', done: '', 'page gone': '', 'in chat': 'info' };
const EVENT = { previewed: 'is previewed', published: 'is published', unpublished: 'is unpublished', schedule: 'on a schedule' };

app({
  title: 'Automations',
  intro: 'When a page is previewed or published, or on a schedule, run a check or prepare a task for the assistant. Results wait here for review.',
  async setup(ctx) {
    const { client, site } = ctx;
    let data = await loadRules(client);
    let results = await loadResults(client);
    let tab = 'results'; let show = 'open';
    const edit = (rule) => {
      const r = rule || { id: newId(), name: '', event: 'published', path: '/*', action: { type: 'check', check: 'compliance' }, active: true };
      const d = structuredClone(r);
      const name = h('input', { value: d.name }); const path = h('input', { value: d.path });
      const prompt = h('textarea', { rows: 4 }, d.action.prompt || 'Use the skill … on {page}. Show me the result before you change the page.');
      const what = live(() => (d.action.type === 'skill' ? field('Prompt for the assistant ({page} is replaced)', prompt) : field('Check', select(Object.entries(CHECKS).map(([k, c]) => [k, c.name]), d.action.check || 'compliance', (v) => { d.action.check = v; }))));
      const every = live(() => d.event === 'schedule' && field('How often', select(['daily', 'weekly'], d.every || 'weekly', (v) => { d.every = v; })));
      return dialog({ title: rule ? 'Edit automation' : 'New automation', ok: 'Save', body: [field('Name', name), field('When a page', select(EVENTS.map((e) => [e, EVENT[e]]), d.event, (v) => { d.event = v; every.update(); })), every, field('Pages', path), field('Then', select([['check', 'Run a check'], ['skill', 'Prepare a task for the assistant']], d.action.type, (v) => { d.action.type = v; what.update(); })), what], onOk: async () => {
        if (!name.value.trim()) throw new Error('Give the automation a name.');
        Object.assign(d, { name: name.value.trim(), path: path.value.trim() || '/*' });
        d.action = d.action.type === 'skill' ? { type: 'skill', prompt: prompt.value } : { type: 'check', check: d.action.check || 'compliance' };
        // A new or redirected rule starts now and does not react to what happened before.
        if (!rule || rule.path !== d.path || rule.event !== d.event) d.since = new Date().toISOString();
        Object.assign(r, d); if (!rule) data.rules.push(r);
        await saveRules(client, data); view.update(); return true;
      } });
    };
    const test = async (rule) => {
      const page = site.pages.find((p) => matches(rule.path, p.path));
      if (!page) throw new Error('No page matches this automation.');
      const r = await runRule(site, rule, { event: rule.event, path: page.path, at: new Date().toISOString(), user: client.user });
      await dialog({ title: `Test on ${page.path}`, ok: 'Close', cancel: null, body: [h('p', null, badge(r.state, TONE[r.state]), ' Not saved.'), r.prompt ? h('pre', null, r.prompt) : h('ul', { class: 'plain' }, r.findings.map((f) => h('li', null, f)))] });
    };
    const close = async (r) => { r.state = 'done'; r.closedBy = client.user; await saveResults(client, results); view.update(); };
    const view = live(() => [
      h('div', { class: 'bar' }, button('Check for new events', busy(async () => { const n = await processEvents(client, { site }); results = await loadResults(client); data = await loadRules(client); tab = 'results'; view.update(); toast(n.length ? `${plural(n.length, 'new result')}.` : 'No new events for your automations. A new event can take a minute or two to appear in the log.'); }), 'primary'), button('New automation', busy(() => edit())), h('span', { class: 'dim small' }, 'With the runner installed this happens on its own. Without it, press the button.')),
      h('div', { class: 'stats' }, stat(data.rules.filter((r) => r.active).length, 'active automations'), stat(results.filter((r) => r.state === 'to review').length, 'to review'), stat(results.filter((r) => r.state === 'waiting for assistant').length, 'waiting for the assistant'), stat(results.filter((r) => r.state === 'passed').length, 'passed')),
      tabs([['results', 'Results'], ['rules', 'Automations']], tab, (t) => { tab = t; view.update(); }),
      tab === 'rules' ? table({ rows: data.rules, key: (r) => r.id, none: 'No automations yet.', columns: [
        { label: 'Name', get: (r) => r.name, cell: (r) => h('b', null, r.name) }, { label: 'When', get: (r) => r.event, cell: (r) => `${r.event === 'schedule' ? `${r.every || 'weekly'}` : `page ${EVENT[r.event]}`} · ${r.path}` }, { label: 'Then', cell: (r) => (r.action.type === 'skill' ? 'Task for the assistant' : CHECKS[r.action.check].name) },
        { label: 'Active', cell: (r) => h('input', { type: 'checkbox', checked: r.active, 'aria-label': `${r.name} active`, onchange: busy(async (e) => { r.active = e.target.checked; await saveRules(client, data); view.update(); }) }) },
        { label: '', cell: (r) => h('span', { class: 'nowrap' }, button('Test', busy(() => test(r)), 'plain'), button('Edit', busy(() => edit(r)), 'plain'), button('Delete', busy(async () => { data.rules.splice(data.rules.indexOf(r), 1); await saveRules(client, data); view.update(); }), 'plain')) }] })
        : [h('div', { class: 'bar' }, field('Show', select([['open', 'Open'], ['all', 'All']], show, (v) => { show = v; view.update(); }))),
          table({ rows: results.filter((r) => show === 'all' || !['passed', 'done', 'page gone'].includes(r.state)), key: (r) => r.id, none: 'Nothing to review.', columns: [
            { label: 'Page', get: (r) => r.path, cell: (r) => [pageLink(ctx, r.path), h('div', { class: 'dim small' }, `${r.event}${r.by ? ` by ${r.by}` : ''}, ${when(r.at)}`)] }, { label: 'Automation', get: (r) => r.rule },
            { label: 'Result', cell: (r) => (r.prompt ? h('span', { class: 'dim' }, r.prompt.slice(0, 140)) : h('ul', { style: 'margin:0;padding-left:18px' }, r.findings.slice(0, 5).map((f) => h('li', null, f)), r.findings.length > 5 && h('li', null, `and ${r.findings.length - 5} more`))) },
            { label: 'State', get: (r) => r.state, cell: (r) => badge(r.state, TONE[r.state]) },
            { label: '', cell: (r) => h('span', { class: 'nowrap' }, ['waiting for assistant', 'in chat'].includes(r.state) && button(r.state === 'in chat' ? 'Put in chat again' : 'Put in chat', busy(async () => { await ctx.ask(r.prompt); r.state = 'in chat'; await saveResults(client, results); view.update(); }), 'plain'), !['passed', 'done', 'page gone'].includes(r.state) && button('Done', busy(() => close(r)), 'plain')) }] })]]);
    return view;
  },
});
