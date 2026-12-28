import { app, h, live, table, badge, button, busy, field, toast, plural, dialog, stat, pageLink, empty } from './ui/ui.js';
import { loadFacts, saveFacts, findUsages, applyFact, suggestFacts, phraseRegex } from './core/facts.js';
import { newId } from './core/ledger.js';

const TONE = { matches: 'good', differs: 'bad', 'fact expired': 'warn', accepted: '' };

app({
  title: 'Fact Registry',
  intro: 'Keep approved numbers and claims in one place. Find pages that say something else and correct them together.',
  async setup(ctx) {
    const { client, site } = ctx;
    const data = await loadFacts(client);
    data.accepted ||= {};
    let open = data.facts[0];
    const picked = new Set();
    const edit = (fact) => {
      const f = fact || { id: newId(), name: '', value: '', phrases: '', owner: '', source: '', expires: '', skip: '' };
      const i = Object.fromEntries(['name', 'value', 'owner', 'source', 'skip'].map((k) => [k, h('input', { value: f[k] || '' })]));
      const phrases = h('textarea', { rows: 3 }, f.phrases); const expires = h('input', { type: 'date', value: f.expires || '' });
      return dialog({ title: fact ? 'Edit fact' : 'New fact', ok: 'Save', body: [field('Name', i.name), field('Approved value (the number)', i.value), field('How pages say it: # is the number, | separates alternatives, one per line', phrases), field('Owner', i.owner), field('Source', i.source), field('Valid until', expires), field('Ignore pages (for example /customer/*)', i.skip)], onOk: async () => {
        const next = { ...f, ...Object.fromEntries(Object.entries(i).map(([k, el]) => [k, el.value.trim()])), phrases: phrases.value.trim(), expires: expires.value };
        if (!next.name || !/\d/.test(next.value)) throw new Error('Enter a name and a value with a number.');
        if (!next.phrases.includes('#')) throw new Error('Write # where the number goes, such as: #+ customers');
        next.phrases.split('\n').forEach(phraseRegex);
        if (fact) Object.assign(fact, next); else data.facts.push(next);
        open = fact || next; await saveFacts(client, data); picked.clear(); view.update(); return true;
      } });
    };
    const fix = async (usages) => {
      const list = usages.filter((u) => picked.has(u.key));
      if (!list.length) throw new Error('Select usages to correct first.');
      if (open.expires && open.expires < new Date().toISOString().slice(0, 10)) throw new Error('This fact has expired. Confirm its value and date first.');
      const byPage = Object.entries(Object.groupBy(list, (u) => u.path)).map(([path, us]) => [path, applyFact(open, site.byPath.get(path), us)]);
      const ok = await dialog({ title: `Correct ${plural(list.length, 'usage')} on ${plural(byPage.length, 'page')}?`, wide: true, ok: 'Correct', body: [...list.map((u) => h('div', { style: 'margin:10px 0' }, h('b', null, u.path), h('div', { class: 'diff' }, h('div', { class: 'old' }, u.text), h('div', { class: 'new' }, u.text.replace(u.match, u.match.replace(u.found, open.value)))))), h('p', { class: 'dim' }, 'Pages are saved, not published.')] });
      if (!ok) return;
      let n = 0;
      await ctx.change({ title: `Correct “${open.name}” to ${open.value}`, skill: 'fact-registry' }, async (run) => { await run.writeAll(byPage.filter(([, r]) => r.replaced).map(([path, r]) => { n += r.replaced; return { path, html: r.page.html, expected: site.byPath.get(path).fingerprint }; })); });
      toast(n === list.length ? `${plural(n, 'usage')} corrected.` : `${n} of ${list.length} corrected. The others are split by formatting or a link: open the page.`, n !== list.length);
      const keep = open.id; await ctx.reload(); return keep;
    };
    const view = live(() => {
      const all = data.facts.map((f) => ({ ...f, fact: f, usages: findUsages(f, site.pages, data.accepted) }));
      const cur = all.find((f) => f.fact === open);
      const n = (f, s) => f.usages.filter((u) => u.state === s).length;
      const known = new Set(data.facts.flatMap((f) => f.phrases.toLowerCase().match(/[a-z]+( [a-z]+)*/g) || []));
      const hints = suggestFacts(site.pages).filter((s) => !known.has(s.noun));
      return [
        h('div', { class: 'stats' }, stat(all.length, 'facts'), stat(all.reduce((x, f) => x + f.usages.length, 0), 'usages'), stat(all.reduce((x, f) => x + n(f, 'differs'), 0), 'differ from the approved value'), stat(all.reduce((x, f) => x + n(f, 'fact expired'), 0), 'rely on an expired fact')),
        h('div', { class: 'bar' }, button('New fact', busy(() => edit()), 'primary')),
        table({ rows: all, key: (f) => f.id, none: 'No facts yet.', onRow: (f) => { open = f.fact; picked.clear(); view.update(); }, columns: [
          { label: 'Fact', get: (f) => f.name, cell: (f) => h('b', null, f.name) }, { label: 'Approved', get: (f) => f.value }, { label: 'Owner', get: (f) => f.owner }, { label: 'Source', get: (f) => f.source }, { label: 'Valid until', get: (f) => f.expires, cell: (f) => (f.expires && f.expires < new Date().toISOString().slice(0, 10) ? badge(`expired ${f.expires}`, 'warn') : f.expires) },
          { label: 'Differ', num: true, get: (f) => n(f, 'differs') }, { label: 'Usages', num: true, get: (f) => f.usages.length }] }),
        cur && h('div', { class: 'card' }, h('div', { class: 'bar', style: 'margin-top:0' }, h('h2', { style: 'margin:0;flex:1' }, `${cur.name}: ${cur.value}`), button('Edit', busy(() => edit(open))), button('Accept difference', busy(async () => { if (!picked.size) throw new Error('Select usages first.'); picked.forEach((k) => { data.accepted[k] = client.user; }); await saveFacts(client, data); picked.clear(); view.update(); })), button('Correct selected…', busy(() => fix(cur.usages)), 'primary')),
          table({ rows: cur.usages.toSorted((a, b) => (b.state === 'differs') - (a.state === 'differs')), key: (u) => u.key, selected: picked, none: 'No page mentions this fact.', columns: [
            { label: 'Page', get: (u) => u.path, cell: (u) => pageLink(ctx, u.path) },
            { label: 'Text', get: (u) => u.text, cell: (u) => { const i = u.text.indexOf(u.match, u.index); const cut = Math.max(0, i - 70); return [cut ? '…' : '', u.text.slice(cut, i), h('mark', null, u.match), u.text.slice(i + u.match.length, i + u.match.length + 80)]; } },
            { label: 'State', get: (u) => u.state, cell: (u) => badge(u.state, TONE[u.state]) }] })),
        h('h2', null, 'Not in the registry yet'), h('p', { class: 'dim' }, 'Numbers about the same thing on several pages. Some belong to customers, not to you.'),
        hints.length ? table({ rows: hints, key: (s) => s.noun, columns: [{ label: 'About', get: (s) => s.noun }, { label: 'Values found', cell: (s) => s.values.slice(0, 6).map(([v, c]) => `${v} (${c})`).join(', ') }, { label: 'Pages', num: true, get: (s) => s.pages }, { label: '', cell: (s) => button('Add as fact', busy(async () => { const f = { id: newId(), name: `Number of ${s.noun}`, value: s.values[0][0], phrases: `#+ ${s.noun}`, owner: '', source: '', expires: '', skip: '' }; data.facts.push(f); if (!await edit(f)) { data.facts.pop(); view.update(); } }), 'plain') }] }) : empty('No candidates.'),
      ];
    });
    return view;
  },
});
