/* Demo mode: a copy of the public test site in memory, plus invented sample runs and settings. */
import { DemoClient, STORE } from '../core/client.js';
import { Page } from '../core/page.js';
import { startRun, decide, undoRun } from '../core/ledger.js';
import { suggestDescription } from '../core/compliance.js';

const DAY = 864e5;
const HOUR = 36e5;
const iso = (t) => new Date(t).toISOString();

const FACTS = [
  { id: 'customers', name: 'Number of customers', value: '32,000', phrases: '#+ customers|companies|service teams', owner: 'Dana Reyes', source: 'Investor fact sheet, October 2026', expires: '2027-03-31', skip: '/customer/*' },
  { id: 'apps', name: 'Apps in the marketplace', value: '1,000', phrases: '#+ prebuilt apps|apps|integrations', owner: 'Sam Okafor', source: 'Marketplace report', expires: '2026-12-01', skip: '' },
];

async function sampleRuns(client, now) {
  const page = async (path) => new Page(path, await client.getHtml(path));
  const run = async ({ hoursAgo, minutes, usage, ...info }, paths, change) => {
    const r = await startRun(client, info);
    for (const path of paths) { const p = await page(path); change(p); await r.write(path, p.html); }
    const start = now - hoursAgo * HOUR;
    Object.assign(r.data, { startedAt: iso(start), endedAt: iso(start + minutes * 6e4), status: 'done', usage });
    r.data.pages.forEach((e, i) => { e.at = iso(start + i * 4e4); });
    await r.save();
    return r.data;
  };
  const by = async (user, data, status, hours) => {
    const me = client.user;
    client.user = user;
    if (status === 'undone') await undoRun(client, data); else await decide(client, data, status);
    (data.decision || data.undo).at = iso(Date.parse(data.endedAt) + hours * HOUR);
    await client.putJson(`${STORE}/runs/${data.id}.json`, data);
    client.user = me;
  };
  const text = (p, i, fn) => { const c = p.chunks.filter((x) => x.tag === 'p' && x.text.length > 80 && !x.el.querySelector('a'))[i]; if (c) c.el.textContent = fn(c.text); };
  const all = (await client.list('/customer')).filter((f) => f.ext).map((f) => f.path).sort();
  const model = 'claude-sonnet-5-6';
  const summary = (p) => text(p, 1, (t) => `${t.split('. ')[0].replace(/\.$/, '')}. The team now answers faster and keeps a personal tone.`);
  const plan = [
    ['Dana Reyes', 'approved', 3, { title: 'Write customer story summaries', skill: 'story-summary', prompt: 'Add a one-sentence outcome to the intro of these stories.', model, user: 'Dana Reyes', hoursAgo: 410, minutes: 6, usage: { input: 182000, output: 9100 } }, all.slice(20, 28), summary],
    ['Dana Reyes', 'approved', 5, { title: 'Write customer story summaries', skill: 'story-summary', prompt: 'Same as last week, next batch.', model, user: 'Dana Reyes', hoursAgo: 240, minutes: 5, usage: { input: 154000, output: 7600 } }, all.slice(28, 34), summary],
    ['Sam Okafor', 'approved', 1, { title: 'Write customer story summaries', skill: 'story-summary', prompt: 'Last batch of stories.', model, user: 'Sam Okafor', hoursAgo: 120, minutes: 4, usage: { input: 98000, output: 5200 } }, all.slice(34, 38), summary],
    ['Sam Okafor', 'undone', 9, { title: 'Rewrite headlines to be punchier', skill: 'headline-writer', prompt: 'Make the headlines shorter and punchier.', model, user: 'Sam Okafor', hoursAgo: 300, minutes: 3, usage: { input: 61000, output: 2100 } }, all.slice(2, 7), (p) => { p.main.querySelector('h1').textContent = 'Support, but awesome!'; }],
    ['Dana Reyes', 'undone', 2, { title: 'Rewrite headlines, second try', skill: 'headline-writer', prompt: 'Shorter headlines, but keep the company name.', model, user: 'Dana Reyes', hoursAgo: 200, minutes: 3, usage: { input: 58000, output: 1900 } }, all.slice(2, 5), (p) => { p.main.querySelector('h1').textContent = `${p.h1.split(' ').slice(0, 4).join(' ')}!`; }],
    ['Dana Reyes', 'approved', 6, { title: 'Rewrite headline for Canva', skill: 'headline-writer', prompt: 'One shorter headline for the Canva story.', model, user: 'Dana Reyes', hoursAgo: 90, minutes: 1, usage: { input: 14000, output: 400 } }, ['/customer/canva'], (p) => { p.main.querySelector('h1').textContent = 'How Canva turns customer feedback into better design'; }],
  ];
  for (const [who, status, hours, info, paths, change] of plan) await by(who, await run(info, paths, change), status, hours);
  // Edited by a person after approval.
  for (const path of ['/customer/canva', all[21], all[29]]) { const p = await page(path); text(p, 0, (t) => `${t} See the full story below.`); await client.putHtml(path, p.html); }
  // The latest run is still open: this is the one the Ledger demo undoes.
  await run({ title: 'Refresh descriptions for search', skill: 'seo-descriptions', prompt: 'Rewrite the description of these stories so that they work in search results. Keep all numbers.', model, user: 'Demo Author', hoursAgo: 2, minutes: 4, usage: { input: 88000, output: 3900 } }, all.slice(8, 14), (p) => p.setMeta('description', `See how ${suggestDescription(p).split(' ').slice(0, 12).join(' ')} … and what changed with Zendesk AI.`));
  const edited = await page(all[9]);
  text(edited, 0, (t) => `${t} Updated by the partner team.`);
  await client.putHtml(all[9], edited.html);
}

export async function createDemo() {
  const data = await (await fetch(new URL('site.json', import.meta.url))).json();
  return demoFrom(data);
}

export async function demoFrom(data, { runs = true } = {}) {
  const now = Date.now();
  const client = new DemoClient({
    org: 'martinbuergi',
    site: 'zendesk',
    pages: structuredClone(data.pages),
    live: Object.fromEntries(Object.keys(data.pages).map((p) => [p, iso(now - 30 * DAY)])),
    public: { '/robots.txt': { status: 200, text: data.robots } },
    json: {
      '/redirects.json': { ':type': 'sheet', total: 1, limit: 1, offset: 0, data: [{ Source: '/customers', Destination: '/customer' }] },
      [`${STORE}/facts.json`]: { facts: FACTS, accepted: {} },
      [`${STORE}/lifecycle.json`]: { rules: [
        { path: '/customer/*', owner: 'Dana Reyes', reviewEvery: 365 },
        { path: '/pricing', owner: 'Sam Okafor', reviewEvery: 90 },
        { path: '/service*', owner: 'Priya Nair', reviewEvery: 180 },
      ], pages: { '/cxtrends': { owner: 'Priya Nair', expires: '2026-12-15' }, '/pricing': { reviewedAt: '2026-08-20' } } },
      [`${STORE}/compliance-history.json`]: [71, 70, 73, 74, 74, 75].map((score, i) => ({ at: iso(now - (42 - i * 7) * DAY), score, pages: Object.keys(data.pages).length, rules: {} })),
      [`${STORE}/prices.json`]: { 'claude-sonnet-5-6': [3, 15] },
      [`${STORE}/automations.json`]: { since: null, rules: [
        { id: 'a1', name: 'Check facts after publishing', event: 'published', path: '/*', action: { type: 'check', check: 'facts' }, active: true },
        { id: 'a2', name: 'Find links to removed pages', event: 'unpublished', path: '/*', action: { type: 'check', check: 'impact' }, active: true },
      ] },
    },
    snapshots: [{ name: 'spring-refresh', title: 'Spring refresh', paths: ['/pricing', '/platform'] }],
    events: [
      { at: iso(now - 0.4 * HOUR), user: 'Dana Reyes', path: '/index', event: 'published' },
      { at: iso(now - 0.7 * HOUR), user: 'Sam Okafor', path: '/why-zendesk', event: 'published' },
      { at: iso(now - 1.2 * HOUR), user: 'Sam Okafor', path: '/customer/docebo', event: 'unpublished' },
      { at: iso(now - 1.6 * HOUR), user: 'Dana Reyes', path: '/customer/babbel', event: 'previewed' },
    ],
  });
  // Three descriptions are taken away, so that the compliance report has something to fix.
  for (const p of ['/sell', '/partner', '/demo']) if (client.docs.has(p)) { const page = new Page(p, client.docs.get(p).html); page.setMeta('description', ''); client.docs.get(p).html = page.html; }
  client.known = new Set(data.known);
  client.takenAt = data.takenAt;
  if (runs) await sampleRuns(client, now);
  return client;
}
