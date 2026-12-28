import { app, h, live, table, badge, button, busy, field, select, toast, dialog, stat, empty, tabs } from './ui/ui.js';
import { loadActions, saveActions, validate, suggestActions, TYPES, FILE } from './core/siteactions.js';
import { docPath } from './core/page.js';

app({
  title: 'Site Actions for Agents',
  intro: 'Decide what a visitor’s AI assistant may do on your site. Only the actions listed and switched on here are offered to it (WebMCP).',
  async setup(ctx) {
    const { client, site } = ctx;
    const actions = await loadActions(client); let tab = 'actions'; let log = [];
    const exists = (p) => site.byPath.has(docPath(p));
    const problems = (a) => validate(a, actions, exists);
    const save = async () => { await saveActions(client, actions); view.update(); };
    const edit = (action) => {
      const a = { name: '', description: '', type: 'open', target: '', fields: '', active: 'no', ...action };
      const i = { name: h('input', { value: a.name, placeholder: 'read_pricing' }), description: h('textarea', { rows: 3 }, a.description), target: h('input', { value: a.target }), fields: h('input', { value: a.fields || '', placeholder: 'first name, work email' }) };
      const type = select(Object.entries(TYPES).map(([k, t]) => [k, t.name]), a.type, () => extra.update());
      const extra = live(() => [field(TYPES[type.value || a.type].hint, i.target), (type.value || a.type) === 'fill' && field('Fields the assistant may fill in, by label. It never sends the form.', i.fields)]);
      return dialog({ title: action ? 'Edit action' : 'New action', ok: 'Save', body: [field('Name', i.name), field('When should the assistant use it?', i.description), field('What it does', type), extra], onOk: async () => {
        const next = { ...a, type: type.value, ...Object.fromEntries(Object.entries(i).map(([k, el]) => [k, el.value.trim()])) };
        const bad = validate(next, actions.filter((x) => x !== action), exists); if (bad.length) throw new Error(bad[0]);
        if (action) Object.assign(action, next); else actions.push(next); await save(); return true;
      } });
    };
    // The real site script runs against a stand-in for the browser API, so a test needs no special browser.
    const test = async () => {
      const { register } = await import('./site/agent-actions.js');
      const tools = [];
      await register({ modelContext: { registerTool: (t) => tools.push(t) }, load: async () => actions, go: (url) => log.unshift(`Would open ${url}`), read: async (path) => (site.byPath.get(docPath(path))?.text || '').slice(0, 1500) });
      return tools;
    };
    const run = async (tool) => {
      const props = Object.keys(tool.inputSchema.properties); const i = props.map((p) => h('input'));
      const args = props.length ? await dialog({ title: `Run ${tool.name}`, ok: 'Run', body: props.map((p, n) => field(p, i[n])), onOk: () => Object.fromEntries(props.map((p, n) => [p, i[n].value])) }) : {};
      if (!args) return;
      const r = await tool.execute(args); log.unshift(`${tool.name} → ${r.content.map((c) => c.text).join(' ').slice(0, 500)}`); view.update();
    };
    const testBox = live(() => h('p', { class: 'dim' }, 'Loading…'));
    const fill = async () => { const tools = await test(); testBox.replaceChildren(h('p', { class: 'dim' }, 'What an assistant gets from the browser. This test uses a stand-in for the browser API and the script that runs on the site.'), tools.length ? table({ rows: tools, key: (t) => t.name, columns: [{ label: 'Tool', cell: (t) => h('code', null, t.name) }, { label: 'Description', get: (t) => t.description }, { label: '', cell: (t) => badge(t.annotations.readOnlyHint ? 'only reads' : 'acts on the page', t.annotations.readOnlyHint ? 'good' : 'warn') }, { label: '', cell: (t) => button('Run', busy(() => run(t)), 'plain') }] }) : empty('No action is switched on.'), log.length ? h('pre', { style: 'margin-top:14px' }, log.join('\n\n')) : ''); };
    const view = live(() => {
      const ideas = suggestActions(site).filter((s) => !actions.some((a) => a.target === s.target)); if (tab === 'test') fill().catch((e) => toast(e.message, true));
      return [h('div', { class: 'stats' }, stat(actions.length, 'actions'), stat(actions.filter((a) => a.active === 'yes').length, 'switched on'), stat(actions.filter((a) => problems(a).length).length, 'with problems')),
        tabs([['actions', 'Actions'], ['test', 'Test']], tab, (t) => { tab = t; view.update(); }),
        ...(tab === 'test' ? [testBox] : [h('div', { class: 'bar' }, button('New action', busy(() => edit()), 'primary'), h('span', { class: 'dim small' }, `Saved in ${FILE}. Changes reach visitors when you publish that sheet.`), h('span', { class: 'push' }), actions.length > 0 && button('Publish…', busy(async () => { const bad = actions.filter((a) => a.active === 'yes' && problems(a).length); if (bad.length) throw new Error(`${bad[0].name}: ${problems(bad[0])[0]}`); if (await dialog({ title: 'Publish the actions?', ok: 'Publish', body: h('p', null, `${actions.filter((a) => a.active === 'yes').length} actions will be offered to visitors’ assistants, if the site loads agent-actions.js.`) })) { await client.publish(FILE); toast('Published.'); } }))),
          table({ rows: actions, key: (a) => a.name, none: 'No actions yet. Start with a suggestion below.', columns: [{ label: 'Name', get: (a) => a.name, cell: (a) => h('code', null, a.name) }, { label: 'When to use it', get: (a) => a.description }, { label: 'Does', get: (a) => a.type, cell: (a) => [TYPES[a.type]?.name || a.type, h('div', { class: 'dim small' }, a.target)] }, { label: 'State', cell: (a) => { const p = problems(a); return p.length ? badge(p[0], 'bad') : badge('valid', 'good'); } }, { label: 'On', cell: (a) => h('input', { type: 'checkbox', 'aria-label': `${a.name} on`, checked: a.active === 'yes', disabled: problems(a).length > 0, onchange: busy(async (e) => { a.active = e.target.checked ? 'yes' : 'no'; await save(); }) }) }, { label: '', cell: (a) => h('span', { class: 'nowrap' }, button('Edit', busy(() => edit(a)), 'plain'), button('Delete', busy(async () => { actions.splice(actions.indexOf(a), 1); await save(); }), 'plain')) }] }),
          ideas.length > 0 && h('div', null, h('h2', null, 'Suggestions from your pages'), table({ rows: ideas, key: (a) => a.name, columns: [{ label: 'Name', cell: (a) => h('code', null, a.name) }, { label: 'When to use it', get: (a) => a.description }, { label: 'Does', cell: (a) => `${TYPES[a.type].name}: ${a.target}` }, { label: '', cell: (a) => button('Add', busy(async () => { actions.push(a); await save(); }), 'plain') }] }))])];
    });
    return view;
  },
});
