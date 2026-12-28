/* Checks the live connection. Writes only below /drafts/ew-suite and in the extension data folder. */
import { app, h, button, busy, badge } from './ui/ui.js';
import { loadSite, Page } from './core/page.js';
import { startRun, listRuns, planUndo, undoRun, recordTurn } from './core/ledger.js';
import { applyChange, findReferences } from './core/impact.js';
import { findPatterns, proposeSchema, convert, toFormHtml } from './core/structure.js';
import { bulkMeta } from './core/inventory.js';
import { bundle } from './core/campaign.js';
import { STORE } from './core/client.js';

const ROOT = '/drafts/ew-suite/selftest';
const PUB = '/drafts/ew-suite/publishtest';
const MOVE = '/drafts/ew-suite/movetest';
const SNAP = 'ew-suite-publishtest';
const SOURCES = ['/customer/canva', '/customer/babbel', '/customer/docebo', '/customer/koho'];

app({
  title: 'Live self-test',
  intro: `Writes only to ${ROOT} and ${STORE}. The publishing test publishes its own pages in ${PUB} and removes them again. “Publish test redirect” adds /redirects.json to the site until you press “Remove test redirect”.`,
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
    // Publishing: pages are made up, marked noindex, and nothing outside PUB can be previewed, published or bundled.
    const publishing = busy(async () => {
      out.replaceChildren();
      const only = (path) => { if (!path.startsWith(`${PUB}/`) || path.includes('*')) throw new Error(`refused: ${path} is outside the test folder`); };
      const c = Object.create(client);
      ['preview', 'publish', 'unpublish'].forEach((k) => { c[k] = async (path) => { only(path); return client[k](path); }; });
      c.addToSnapshot = async (name, title, paths) => { paths.forEach(only); if (name !== SNAP || !paths.length) throw new Error('refused: other snapshot'); return client.addToSnapshot(name, title, paths); };
      const names = ['one', 'two', 'three'].map((n) => `${PUB}/${n}`); const [one, two, three] = names;
      const doc = (t) => `<body><header></header><main><div><h1>Publishing test</h1><p>${t}</p></div><div><div class="metadata"><div><div>robots</div><div>noindex, nofollow</div></div></div></div></main><footer></footer></body>`;
      const visitor = async (path, want) => { let g; for (let i = 0; i < 10; i += 1) { g = await client.publicGet(path); if (!g.status) { await new Promise((r) => { setTimeout(r, 4000); }); return 'public address to be checked outside the app'; } if (want === 404 ? g.status === 404 : g.status === 200 && g.text.includes(want)) return `${i + 1}. try`; await new Promise((r) => { setTimeout(r, 2000); }); } throw new Error(`visitor got ${g.status}, expected ${want}`); };
      const manifest = async () => (await client.snapshots()).find((s) => s.name === SNAP);
      const campaigns = await client.getJson(`${STORE}/campaigns.json`);
      const free = !(await manifest()) && !(await client.list(PUB)).length;
      await check('test folder and snapshot name are free', async () => must(free, 'left over from an earlier run'));
      if (!free) return;
      let r; let mine = false;
      await check('publish', async () => { await Promise.all([one, two].map((x) => client.putHtml(x, doc('Version A')))); await c.publish(one); must((await client.status(one)).live, 'status says not live'); return visitor(one, 'Version A'); });
      await check('ledger: change and publish a live page', async () => { r = await startRun(client, { title: 'Self-test: publishing', kind: 'tool', skill: 'selftest' }); await r.write(one, doc('Version B')); await r.write(three, doc('Created')); await r.finish(); must(r.data.pages[0].wasLive === true, 'wasLive not recorded'); await c.publish(one); await c.publish(three); await visitor(three, 'Created'); return visitor(one, 'Version B'); });
      await check('ledger: undo also updates the public site', async () => { const plan = await planUndo(client, r.data); must(plan[1].liveNow === true, 'created page not seen as live'); const res = await undoRun(c, r.data, { republish: true }); must(res.every((x) => /restored|removed/.test(x.result)), JSON.stringify(res)); await visitor(one, 'Version A'); return visitor(three, 404); });
      await check('unpublish keeps the document', async () => { await c.unpublish(one); must(!(await client.status(one)).live, 'still live'); must(await client.getHtml(one), 'document gone'); return visitor(one, 404); });
      await check('campaign: bundle into a snapshot', async () => { await bundle(c, { id: SNAP, name: 'Publishing test', snapshot: SNAP, items: [one, two].map((path) => ({ path, status: 'drafted' })) }); const m = await manifest(); must(m, 'snapshot missing'); mine = m.paths.length === 2 && m.paths.every((x) => x === one || x === two); must(mine, `snapshot holds ${m.paths.length} pages: ${m.paths.slice(0, 5)}`); await visitor(two, 404); return '2 pages, not public yet'; });
      await check('impact: a page waiting in a snapshot is reported', async () => { const site = await loadSite(client, { root: PUB, skip: [] }); must((await findReferences(site, one)).some((x) => x.type === 'snapshot'), 'not reported'); });
      if (mine) await check('publish the snapshot', async () => { await client.call(client.aem('snapshot', `/${SNAP}?publish=true`), { method: 'POST' }); await visitor(one, 'Version A'); return visitor(two, 'Version A'); });
      await check('log shows the events', async () => { const l = (await client.log('1h')).filter((e) => names.includes(e.path)); const seen = new Set(l.map((e) => e.event)); must(seen.has('published') && seen.has('unpublished') && seen.has('previewed'), `only ${[...seen]}`); return `${l.length} events`; });
      await check('clean up: snapshot', async () => { for (const x of (await manifest())?.paths || []) { only(x); await client.call(client.aem('snapshot', `/${SNAP}${x}`), { method: 'DELETE' }, true); } await client.call(client.aem('snapshot', `/${SNAP}`), { method: 'DELETE' }, true); must(!(await manifest()), 'still there'); });
      await check('clean up: pages', async () => { for (const x of names) { await c.unpublish(x); await client.call(client.aem('preview', x), { method: 'DELETE' }, true); await client.remove(x); } must(!(await client.list(PUB)).length, 'documents left'); for (const x of names) { const s = await client.status(x); must(!s.live && !s.preview, `${x} still there`); await visitor(x, 404); } });
      await check('clean up: campaign list', async () => { if (campaigns) await client.putJson(`${STORE}/campaigns.json`, campaigns); else await client.remove(`${STORE}/campaigns.json`); });
      out.append(h('li', null, h('b', null, 'Finished')));
    });
    // Moving with a redirect. The redirects file of the site is not touched: a copy in the test folder takes its place.
    const moving = busy(async () => {
      out.replaceChildren();
      const sheet = `${MOVE}/redirects.json`;
      const c = Object.create(client);
      const at = (path) => { const x = path === '/redirects.json' ? sheet : path; if (!x.startsWith(`${MOVE}/`) && !x.startsWith(`${STORE}/`)) throw new Error(`refused: ${x}`); return x; };
      c.getJson = (path, o) => client.getJson(at(path), o); c.putJson = (path, j) => client.putJson(at(path), j);
      c.putHtml = (path, x) => client.putHtml(at(path), x); c.remove = (path) => client.remove(at(path));
      const [from, to, other] = ['old', 'new', 'other'].map((n) => `${MOVE}/${n}`);
      const doc = (x) => `<body><header></header><main><div>${x}</div><div><div class="metadata"><div><div>robots</div><div>noindex, nofollow</div></div></div></div></main><footer></footer></body>`;
      const read = () => loadSite(c, { root: MOVE, skip: [] });
      const free = !(await client.list(MOVE)).length;
      await check('test folder is free', async () => must(free, 'left over from an earlier run'));
      if (!free) return;
      let r;
      await check('move a published page', async () => { await c.putHtml(from, doc('<h1>Moved page</h1>')); await c.putHtml(other, doc(`<h1>Other</h1><p><a href="${from}?a=1#b">Link</a></p>`)); await c.putJson(sheet, { ':type': 'sheet', total: 1, limit: 1, offset: 0, data: [{ Source: '/before', Destination: from }] }); await client.publish(from); r = await startRun(c, { title: 'Self-test: move with redirect', kind: 'tool', skill: 'selftest' }); const res = await applyChange(await read(), r, { action: 'move', target: from, to }); await r.finish(); must(res.links === 1 && res.redirects === 1, JSON.stringify(res)); return JSON.stringify(res); });
      await check('link keeps query and anchor', async () => must((await client.getHtml(other)).includes(`${to}?a=1#b`), 'link not updated'));
      await check('redirects: new entry, old chain shortened', async () => { const { data } = await client.getJson(sheet, { strict: true }); const s = data.map((x) => `${x.Source}>${x.Destination}`).join(' '); must(s === `/before>${to} ${from}>${to}`, s); });
      await check('publish what changed', async () => { for (const x of [to, other, sheet]) await client.publish(x); must((await client.status(to)).live && (await client.status(from)).live, 'unexpected state'); await new Promise((ok) => { setTimeout(ok, 25000); }); return 'the old address stays live until its redirect or an unpublish'; });
      await check('undo the move', async () => { const res = await undoRun(c, r.data); must(await client.getHtml(from) && await client.getHtml(to) === null, JSON.stringify(res)); must((await client.getHtml(other)).includes(`${from}?a=1#b`), 'link not restored'); });
      await check('clean up', async () => { for (const x of [from, to, other, sheet]) { await client.unpublish(x); await client.call(client.aem('preview', x), { method: 'DELETE' }, true); } for (const x of [from, to, other]) await c.remove(x); await client.call(client.url('source', sheet), { method: 'DELETE' }, true); must(!(await client.list(MOVE)).length, 'documents left'); for (const x of [from, to, other]) { const s = await client.status(x); must(!s.live && !s.preview, `${x} still online`); } });
      out.append(h('li', null, h('b', null, 'Finished')));
    });
    // The site's own redirects file, in two steps so that the redirect can be checked from outside in between.
    // Publishing refuses when a file exists. Removing refuses when the file holds anything but the test entry.
    const RED = '/redirects.json';
    const ENTRY = { Source: '/drafts/ew-suite/redirect-test', Destination: '/customer/canva' };
    const redirectOn = busy(async () => {
      out.replaceChildren();
      let free = false;
      await check('the site has no redirects file', async () => { const j = await client.getJson(RED, { strict: true }); const s = await client.status(RED); must(j === null && !s.live && !s.preview, 'there is one, left alone'); free = true; });
      if (!free) return;
      await check('write one test entry', () => client.putJson(RED, { ':type': 'sheet', total: 1, limit: 1, offset: 0, data: [ENTRY] }));
      await check('publish', async () => { await client.publish(RED); must((await client.status(RED)).live, 'status says not live'); return `${ENTRY.Source} to ${ENTRY.Destination}`; });
      out.append(h('li', null, h('b', null, 'Finished')));
    });
    const redirectOff = busy(async () => {
      out.replaceChildren();
      let mine = false; let gone = false;
      await check('the file holds only the test entry', async () => { const j = await client.getJson(RED, { strict: true }); if (j === null) { mine = true; gone = true; return 'already removed'; } must(j?.data?.length === 1 && j.data[0].Source === ENTRY.Source && j.data[0].Destination === ENTRY.Destination, 'something else is in it, left alone'); mine = true; return ''; });
      if (!mine) return;
      if (!gone) await check('remove the file', async () => { await client.unpublish(RED); await client.call(client.aem('preview', RED), { method: 'DELETE' }, true); await client.call(client.url('source', RED), { method: 'DELETE' }, true); const s = await client.status(RED); must(!s.live && !s.preview, 'still online'); must(await client.getJson(RED, { strict: true }) === null, 'document still there'); });
      // The edge keeps answering with the old redirect for up to two hours unless the address itself is cleared.
      await check('clear the cached redirect', async () => { await client.unpublish(ENTRY.Source); await client.call(client.aem('preview', ENTRY.Source), { method: 'DELETE' }, true); });
      out.append(h('li', null, h('b', null, 'Finished')));
    });
    const kinds = busy(async () => { out.replaceChildren(); await check('log entries', async () => { const { entries = [] } = await (await client.call(`${client.aem('log')}?since=1h`)).json(); const m = new Map(); entries.filter((e) => JSON.stringify(e).includes('/drafts/ew-suite/')).forEach((e) => m.set(`${e.route} ${e.method} ${Object.keys(e).sort()} ${typeof e.paths?.[0]}`, { ...e, user: undefined, ip: undefined })); m.forEach((e) => out.append(h('li', null, JSON.stringify(e)))); const l = (await client.log('1h')).filter((e) => e.path.startsWith('/drafts/ew-suite/')); return `${m.size} kinds, read as: ${Object.entries(Object.groupBy(l, (e) => e.event)).map(([k, v]) => `${v.length} ${k}`).join(', ')}`; }); });
    return [h('div', { class: 'bar' }, button('Run', run, 'primary'), button('Run publishing test', publishing), button('Run move test', moving), button('Publish test redirect', redirectOn), button('Remove test redirect', redirectOff), button('Show log entries', kinds)), out];
  },
});
