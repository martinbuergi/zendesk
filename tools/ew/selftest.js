/* Checks the live connection. Writes only below /drafts/ew-suite and in the extension data folder. */
import { app, h, button, busy, badge } from './ui/ui.js';
import { loadSite, Page } from './core/page.js';
import { startRun, listRuns, planUndo, undoRun, recordTurn } from './core/ledger.js';
import { applyChange, findReferences } from './core/impact.js';
import { findPatterns, proposeSchema, convert, toFormHtml } from './core/structure.js';
import { bulkMeta } from './core/inventory.js';
import { STORE } from './core/client.js';

const ROOT = '/drafts/ew-suite/selftest';
const SOURCES = ['/customer/canva', '/customer/babbel', '/customer/docebo', '/customer/koho'];

app({
  title: 'Live self-test',
  intro: `Writes only to ${ROOT} and ${STORE}. Publishes nothing.`,
  needs: 'store',
  setup(ctx) {
    const { client } = ctx;
    const out = h('ul', { class: 'plain' });
    const check = async (name, fn) => {
      const t = Date.now();
      try { const note = await fn(); out.append(h('li', null, badge('pass', 'good'), ` ${name}`, note ? `: ${note}` : '', h('span', { class: 'dim small' }, ` ${Date.now() - t} ms`))); } catch (e) { out.append(h('li', null, badge('FAIL', 'bad'), ` ${name}: ${e.message}`)); }
    };
    const must = (ok, why) => { if (!ok) throw new Error(why); };
    const fp = async (p) => { const x = await client.getHtml(p); return x === null ? null : new Page(p, x).fingerprint; };
    const load = () => loadSite(client, { root: ROOT, skip: [] });
    const p = (n) => `${ROOT}/${n}`;
    const run = busy(async () => {
      out.replaceChildren();
      const was = {}; let r;
      await check('signed-in name', async () => (client.user === 'You' ? 'not available' : 'found'));
      await check('store: write and read JSON', async () => { await client.putJson(`${STORE}/selftest.json`, { a: [1, { b: 'ä' }] }); const j = await client.getJson(`${STORE}/selftest.json`); must(j?.a?.[1]?.b === 'ä', `got ${JSON.stringify(j)}`); await client.remove(`${STORE}/selftest.json`); must(await client.getJson(`${STORE}/selftest.json`) === null, 'not removed'); });
      await check('copy four pages', async () => { for (const s of SOURCES) { const html = await client.getHtml(s); must(html, `${s} missing`); await client.putHtml(p(s.split('/').pop()), html.replace('</main>', `<div><p><a href="${p('canva')}">See Canva</a></p></div></main>`)); } const a = await fp(p('canva')); must(a === await fp(p('canva')), 'unstable fingerprint'); });
      await check('list folder', async () => { const l = await client.list(ROOT); must(l.length >= 4 && l[0].lastModified, JSON.stringify(l[0])); return `${l.length} files`; });
      await check('ledger: bulk edit creates versions', async () => { const site = await load(); for (const n of ['canva', 'babbel', 'docebo']) was[n] = await fp(p(n)); r = await startRun(client, { title: 'Self-test: set topic', kind: 'tool', skill: 'selftest' }); must(await bulkMeta(site, r, [p('canva'), p('babbel'), p('docebo')], 'topic', 'test') === 3, 'not all changed'); await r.write(p('created'), '<body><header></header><main><div><h1>Created</h1></div></main><footer></footer></body>'); await r.finish(); const v = r.data.pages.filter((x) => x.version).length; return `${v} versions, ${r.data.pages.filter((x) => x.backup).length} own copies`; });
      await check('ledger: conflict is noticed', async () => { const x = new Page(p('babbel'), await client.getHtml(p('babbel'))); x.setMeta('topic', 'human'); await client.putHtml(p('babbel'), x.html); const plan = Object.fromEntries((await planUndo(client, r.data)).map((e) => [e.path.split('/').pop(), e.step])); must(plan.canva === 'restore' && plan.babbel === 'conflict' && plan.created === 'remove', JSON.stringify(plan)); });
      await check('ledger: undo', async () => { const res = await undoRun(client, r.data); must(await fp(p('canva')) === was.canva && await fp(p('docebo')) === was.docebo, `not restored: ${JSON.stringify(res)}`); must(await client.getHtml(p('created')) === null, 'created page still there'); must(new Page('/x', await client.getHtml(p('babbel'))).meta.topic === 'human', 'edit lost'); });
      await check('ledger: runs are listed', async () => { must((await listRuns(client)).some((x) => x.id === r.data.id), 'run missing'); });
      await check('ledger: chat turn recording', async () => { const base = await load(); const x = base.byPath.get(p('koho')).clone(); x.setMeta('topic', 'chat'); await client.putHtml(p('koho'), x.html); const { run: rec } = await recordTurn(client, base, { status: 'completed' }, ROOT); must(rec?.pages.length === 1, `${rec?.pages.length} pages`); await undoRun(client, rec); must(await fp(p('koho')) === base.byPath.get(p('koho')).fingerprint, 'not restored'); });
      await check('impact: move in a folder', async () => { const site = await load(); const n = (await findReferences(site, p('canva'))).length; const m = await startRun(client, { title: 'Self-test: move', kind: 'tool', skill: 'selftest' }); const res = await applyChange(site, m, { action: 'move', target: p('canva'), to: p('canva-moved'), redirect: false }); await m.finish(); must(res.links === n + 1 /* its link to itself */ && (await findReferences(await load(), p('canva'))).length === 0, JSON.stringify(res)); await undoRun(client, m.data); must(await fp(p('canva')) === was.canva && await client.getHtml(p('canva-moved')) === null, 'undo of move failed'); return `${n} links`; });
      await check('structure: convert and save', async () => { const site = await load(); const [g] = findPatterns(site.pages); const model = proposeSchema(g, 'customer-story'); const d = convert(g.pages[0], model); await client.putHtml(p('structured'), toFormHtml(d)); must((await client.getHtml(p('structured'))).includes('x-schema-name'), 'not stored'); return `${d.coverage}% of the text`; });
      await check('status and log', async () => { const s = await client.status('/index'); const l = await client.log('90d'); const e = l.at(-1); must(!l.length || (e.event && e.path.startsWith('/') && !Number.isNaN(Date.parse(e.at))), JSON.stringify(e)); return `home live: ${Boolean(s.live)}, ${l.length} events in 90 days${e ? `, last: ${e.event} ${e.path}` : ''}`; });
      await check('snapshots', async () => `${(await client.snapshots()).length} found`);
      await check('clean up test pages', async () => { for (const f of await client.list(ROOT)) await client.remove(f.path); must(!(await client.list(ROOT)).length, 'left over'); });
      out.append(h('li', null, h('b', null, 'Finished')));
    });
    return [h('div', { class: 'bar' }, button('Run', run, 'primary')), out];
  },
});
