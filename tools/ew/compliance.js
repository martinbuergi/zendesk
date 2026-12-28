import { app, h, live, table, badge, button, busy, field, select, toast, plural, dialog, stat, pageLink, trend, tabs, download } from './ui/ui.js';
import { runChecks, saveReport, loadHistory, suggestDescription } from './core/compliance.js';
import { docPath } from './core/page.js';

const tone = (s) => (s >= 85 ? 'good' : s >= 65 ? 'warn' : 'bad');

app({
  title: 'Site Compliance Report',
  intro: 'The same checks on every page: titles, descriptions, headings, alternative texts, links and structured data. With a trend and fixes for many pages at once.',
  async setup(ctx) {
    const { client, site } = ctx;
    // A link without an authored page may still work (redirect, page from code): ask the site.
    const known = client.known || new Set(); let unread = 0;
    if (!client.demo) {
      const { brokenLinks } = await import('./core/impact.js');
      const { pool } = await import('./core/page.js');
      const all = [...new Set(brokenLinks(site).map((b) => b.to))];
      await pool(all.slice(0, 300), 8, async (p) => {
        if (await client.getHtml(p) !== null) { known.add(p); return; }
        const { status } = await client.publicGet(p);
        if (status !== 404) known.add(p);
        if (!status) unread += 1;
      });
      all.slice(300).forEach((p) => known.add(p));
      unread += Math.max(0, all.length - 300);
    }
    const report = runChecks(site, { known: (p) => known.has(p) || known.has(docPath(p)) });
    let history = await loadHistory(client);
    if (client.demo) history = await saveReport(client, report);
    let tab = 'rules'; let rule = ''; let folder = '';
    const fixDescriptions = async () => {
      const list = report.pages.filter((p) => p.issues.some((i) => i.rule === 'description')).map((p) => ({ ...p, input: h('textarea', { rows: 2, maxlength: 160 }, suggestDescription(site.byPath.get(p.path))) }));
      if (!list.length) throw new Error('Every page has a description.');
      const done = await dialog({ title: `Descriptions for ${plural(list.length, 'page')}`, wide: true, ok: 'Save', body: [h('p', { class: 'dim' }, 'Taken from the first paragraph of each page. Edit them, or empty a field to skip the page. Pages are saved, not published.'), list.map((p) => field(p.path, p.input))], onOk: () => ctx.change({ title: 'Add missing descriptions', skill: 'compliance-report' }, async (run) => {
        let n = 0;
        for (const p of list) if (p.input.value.trim()) { const page = site.byPath.get(p.path); const copy = page.clone(); copy.setMeta('description', p.input.value.trim()); await run.write(p.path, copy.html, { expected: page.fingerprint }); n += 1; }
        return `${n}`;
      }) });
      if (done) { toast(`${plural(Number(done), 'description')} added.`); await ctx.reload(); }
    };
    const FIX = {
      auto: () => fixDescriptions(),
      assistant: (r) => { const pages = report.pages.filter((p) => p.issues.some((i) => i.rule === r.id)).slice(0, 20); return ctx.ask(`Fix “${r.name}” on these pages. Show me each change before saving. Leave decorative images without a description and list them.\n${pages.map((p) => `- ${p.path}: ${p.issues.find((i) => i.rule === r.id).detail}`).join('\n')}`); },
      'agent-view': () => { window.location.href = `agentview.html${window.location.search}`; },
    };
    const view = live(() => {
      const list = report.pages.filter((p) => (!rule || p.issues.some((i) => i.rule === rule)) && (!folder || p.folder === folder)).sort((a, b) => a.score - b.score);
      const last = history.at(-2);
      return [
        unread > 0 && h('p', null, badge('Check', 'warn'), ` ${plural(unread, 'link target')} could not be checked and are not counted as broken.`),
        h('div', { class: 'stats' }, stat(report.score, `score of 100${last ? ` (${report.score - last.score >= 0 ? '+' : ''}${report.score - last.score} since ${last.at.slice(5, 10)})` : ''}`), stat(report.pages.length, 'pages checked'), stat(report.pages.filter((p) => !p.issues.length).length, 'without issues'), stat(report.pages.reduce((n, p) => n + p.issues.length, 0), 'issues')),
        history.length > 1 && h('div', { class: 'card' }, h('h3', null, 'Score over time', client.demo && h('span', { class: 'dim small' }, ' · earlier points are invented')), trend(history.slice(-12).map((x) => ({ label: x.at.slice(5, 10), value: x.score })), 'points')),
        h('div', { class: 'bar' }, h('span', { class: 'push' }), !client.demo && button('Save to trend', busy(async () => { history = await saveReport(client, report); view.update(); toast('Saved.'); })), button('Export', () => download('compliance.json', JSON.stringify(report, null, 2), 'application/json'))),
        tabs([['rules', 'By rule'], ['folders', 'By folder'], ['pages', 'By page']], tab, (t) => { tab = t; view.update(); }),
        tab === 'rules' && table({ rows: report.byRule.toSorted((a, b) => b.count * b.weight - a.count * a.weight), key: (r) => r.id, onRow: (r) => { rule = r.id; tab = 'pages'; view.update(); }, columns: [
          { label: 'Rule', get: (r) => r.name, cell: (r) => h('b', null, r.name) }, { label: 'Pages', num: true, get: (r) => r.count }, { label: 'Weight', num: true, get: (r) => r.weight },
          { label: '', cell: (r) => r.fix && r.count > 0 && button({ auto: 'Fix…', assistant: 'Ask assistant…', 'agent-view': 'Open Agent View' }[r.fix], busy(() => FIX[r.fix](r)), 'plain') }] }),
        tab === 'folders' && table({ rows: report.byFolder, key: (f) => f.folder, onRow: (f) => { folder = f.folder; tab = 'pages'; view.update(); }, columns: [{ label: 'Folder', get: (f) => f.folder }, { label: 'Score', num: true, get: (f) => f.score, cell: (f) => badge(String(f.score), tone(f.score)) }, { label: 'Pages', num: true, get: (f) => f.pages }, { label: 'Issues', num: true, get: (f) => f.issues }] }),
        ...(tab === 'pages' ? [h('div', { class: 'bar' }, field('Rule', select([['', 'All rules'], ...report.byRule.map((r) => [r.id, r.name])], rule, (v) => { rule = v; view.update(); })), field('Folder', select([['', 'All folders'], ...report.byFolder.map((f) => f.folder)], folder, (v) => { folder = v; view.update(); }))),
          table({ rows: list, none: 'No page has this issue.', columns: [{ label: 'Page', get: (p) => p.title, cell: (p) => [pageLink(ctx, p.path, p.title), h('div', { class: 'dim small' }, p.path)] }, { label: 'Score', num: true, get: (p) => p.score, cell: (p) => badge(String(p.score), tone(p.score)) }, { label: 'Issues', get: (p) => p.issues.length, cell: (p) => h('ul', { style: 'margin:0;padding-left:18px' }, p.issues.map((i) => h('li', null, `${report.byRule.find((r) => r.id === i.rule).name}: ${i.detail}`))) }] })] : []),
      ];
    });
    return view;
  },
});
