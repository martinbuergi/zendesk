import { app, h, live, badge, button, busy, field, toast, tabs, dialog, stat, pageLink, table, webPath } from './ui/ui.js';
import { toMarkdown, questions, buildJsonLd, botAccess, hiddenBlocks, score, pageType } from './core/agentview.js';
import { docPath } from './core/page.js';

app({
  title: 'Agent View',
  intro: 'See a page the way AI assistants and search engines read it: plain text, settings, structured data, and the questions it answers.',
  async setup(ctx) {
    const { client, site } = ctx;
    const file = await client.robots(); const robots = file || ''; const unread = file === null;
    let page = site.byPath.get(docPath(ctx.page || '/index')) || site.pages[0];
    let tab = ctx.tab || 'questions';
    const input = h('input', { value: webPath(page.path), size: 36, 'aria-label': 'Page' }); input.setAttribute('list', 'pages');
    const list = h('datalist', { id: 'pages' }, site.pages.map((p) => h('option', { value: webPath(p.path) })));
    const show = () => { const p = site.byPath.get(docPath(input.value.trim())); if (!p) throw new Error('No page at this address.'); page = p; ctx.page = p.path; view.update(); };
    const addJsonLd = async () => {
      const origin = `https://main--${client.site}--${client.org}.aem.live`;
      const text = h('textarea', { rows: 16, style: 'font-family:ui-monospace,monospace;font-size:12.5px' }, JSON.stringify(buildJsonLd(page, { origin, name: client.site.replace(/^./, (c) => c.toUpperCase()) }), null, 2));
      const ok = await dialog({ title: 'Structured data for this page', wide: true, ok: 'Save to page', body: [h('p', { class: 'dim' }, `Built from what is on the page, nothing is added. Replace ${origin} if the site has its own domain.`), text], onOk: async () => { let json; try { json = JSON.stringify(JSON.parse(text.value)); } catch (e) { throw new Error(`Not valid JSON: ${e.message}`); } await ctx.change({ title: `Add structured data to ${webPath(page.path)}`, skill: 'agent-view' }, (run) => { const c = page.clone(); c.setMeta('json-ld', json); return run.write(page.path, c.html, { expected: page.fingerprint }); }); return true; } });
      if (ok) { toast('Structured data saved. Preview the page to check it.'); await ctx.reload(); }
    };
    const view = live(() => {
      const qs = questions(page); const md = toMarkdown(page); const hidden = hiddenBlocks(page); const bots = botAccess(robots, webPath(page.path)); const open = qs.filter((q) => !q.answer);
      const ld = page.meta['json-ld'];
      return [
        h('div', { class: 'stats' }, stat(score(page), 'ready for AI, of 100'), stat(`${qs.length - open.length} of ${qs.length}`, `questions answered (${pageType(page).toLowerCase()})`), stat(ld ? 'Yes' : 'No', 'structured data'), stat(unread ? 'unknown' : `${bots.filter((b) => b.allowed).length} of ${bots.length}`, 'AI crawlers allowed')),
        tabs([['questions', 'Questions'], ['text', 'Text'], ['data', 'Settings and data'], ['access', 'Access'], ['all', 'All pages']], tab, (t) => { tab = t; ctx.tab = t; view.update(); }),
        tab === 'questions' && h('div', null, h('ul', { class: 'plain' }, qs.map((q) => h('li', null, badge(q.answer ? 'answered' : 'missing', q.answer ? 'good' : 'bad'), ' ', h('b', null, q.question), q.answer && h('div', { class: 'dim' }, `“${q.answer.slice(0, 220)}”`)))), open.length > 0 && h('div', { class: 'bar' }, button('Ask the assistant to close the gaps', busy(() => ctx.ask(`The page ${webPath(page.path)} does not answer: ${open.map((q) => q.question).join(' ')} Propose short additions based only on approved content of this site. Show them to me before you change the page.`)), 'primary'))),
        tab === 'text' && h('div', null, hidden.length > 0 && h('p', null, badge('Check', 'warn'), ` These blocks may load content by script, which many crawlers do not run: ${hidden.join(', ')}.`), h('p', { class: 'dim small' }, `About ${Math.round(md.length / 4).toLocaleString('en')} tokens`), h('pre', null, md)),
        tab === 'data' && h('div', { class: 'cols' }, h('div', null, h('h3', null, 'Settings'), table({ rows: Object.entries(page.meta).filter(([k]) => k !== 'json-ld'), key: (r) => r[0], columns: [{ label: 'Name', get: (r) => r[0] }, { label: 'Value', get: (r) => r[1] }] })), h('div', null, h('div', { class: 'bar', style: 'margin:0 0 8px' }, h('h3', { style: 'margin:0;flex:1' }, 'Structured data (JSON-LD)'), button(ld ? 'Replace…' : 'Create…', busy(addJsonLd), 'primary')), ld ? h('pre', null, (() => { try { return JSON.stringify(JSON.parse(ld), null, 2); } catch { return ld; } })()) : h('p', { class: 'dim' }, 'None on this page.'))),
        tab === 'access' && h('div', null, unread ? h('p', null, badge('Check', 'warn'), ' The app cannot read robots.txt of this site, so this is unknown. ', h('a', { href: `https://main--${client.site}--${client.org}.aem.live/robots.txt`, target: '_blank' }, 'Open robots.txt')) : table({ rows: bots, key: (b) => b.bot, columns: [{ label: 'Crawler', get: (b) => b.bot }, { label: 'This page', get: (b) => b.allowed, cell: (b) => badge(b.allowed ? 'allowed' : 'blocked', b.allowed ? 'good' : 'bad') }] }), h('p', { class: 'dim small', style: 'margin-top:10px' }, 'From robots.txt on aem.live. AEM blocks crawlers there by default. Your own domain can have different rules, and a firewall can block crawlers as well.')),
        tab === 'all' && table({ rows: site.pages.map((p) => ({ path: p.path, title: p.title, s: score(p), gaps: questions(p).filter((q) => !q.answer).map((q) => q.question) })).sort((a, b) => a.s - b.s), onRow: (r) => { page = site.byPath.get(r.path); ctx.page = r.path; input.value = webPath(r.path); tab = 'questions'; view.update(); }, columns: [{ label: 'Page', get: (r) => r.title }, { label: 'Address', get: (r) => webPath(r.path) }, { label: 'Score', num: true, get: (r) => r.s }, { label: 'Not answered', cell: (r) => h('span', { class: 'dim' }, r.gaps.join(' ')) }] }),
      ];
    });
    return [list, h('div', { class: 'bar' }, field('Page', input), button('Show', busy(async () => show()), 'primary'), pageLink(ctx, page.path, 'Open in editor')), view];
  },
});
