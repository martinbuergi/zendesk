/* Campaign Workspace: brief → plan → drafts → one snapshot. */
import { slug, docPath, esc, matches, pool } from './page.js';
import { STORE } from './client.js';

const FILE = `${STORE}/campaigns.json`;
export const loadCampaigns = async (client) => (await client.getJson(FILE)) || [];
export async function saveCampaign(client, campaign) {
  const list = (await loadCampaigns(client)).filter((c) => c.id !== campaign.id);
  await client.putJson(FILE, [campaign, ...list]);
}

const DAY = 864e5;
const minus = (date, days) => new Date(new Date(date).getTime() - days * DAY).toISOString().slice(0, 10);
const STOP = new Set('about after also and are for from have into more new our that the their them they this with your will than when what which while within page pages launch campaign show want make every'.split(' '));

/** Existing pages that share the words of the brief: links to add, pages to update. */
export function relatedPages(site, brief, limit = 5) {
  const words = [...new Set(`${brief.name} ${brief.goal} ${brief.audience}`.toLowerCase().match(/[a-z]{3,}/g) || [])].filter((w) => !STOP.has(w));
  const df = new Map(words.map((w) => [w, site.pages.filter((p) => p.text.toLowerCase().includes(w)).length]));
  return site.pages.filter((p) => !/\/(nav|footer)/.test(p.path) && !matches('/campaigns/*,/omnichannel/*', p.path)).map((p) => {
    const head = `${p.title} ${p.description}`.toLowerCase();
    const body = p.text.toLowerCase();
    const hits = words.filter((w) => body.includes(w));
    const score = hits.reduce((n, w) => n + Math.log(1 + site.pages.length / df.get(w)) * (head.includes(w) ? 3 : 1), 0);
    return { path: p.path, title: p.title, score, words: hits.slice(0, 4) };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

export function buildPlan(site, brief, root = '/campaigns') {
  const id = slug(brief.name);
  const base = `${root}/${id}`;
  const item = (kind, title, path, before, extra = {}) => ({ kind, title, path, due: minus(brief.date, before), status: 'planned', ...extra });
  const items = [
    item('page', brief.name, base, 7, { note: 'Landing page with the message and one call to action' }),
    item('page', `${brief.name}: questions and answers`, `${base}/faq`, 5, { note: 'Answers people and assistants look for' }),
    item('page', `Thank you: ${brief.name}`, `${base}/thank-you`, 5, { note: 'Shown after sign-up' }),
    item('fragment', `${brief.name} teaser`, `${base}/teaser`, 4, { note: 'Reusable banner for other pages' }),
    ...relatedPages(site, brief, 3).map((r) => item('update', r.title, r.path, 2, { note: `Add the teaser. Shares: ${r.words.join(', ')}` })),
  ];
  return { id, ...brief, base, snapshot: `campaign-${id}`.slice(0, 50), items, createdAt: new Date().toISOString() };
}

const wrap = (sections, meta) => `<body><header></header><main>${sections.map((s) => `<div>${s}</div>`).join('')}<div><div class="metadata">${Object.entries(meta).filter(([, v]) => v).map(([k, v]) => `<div><div>${k}</div><div><p>${esc(v)}</p></div></div>`).join('')}</div></div></main><footer></footer></body>`;

/** A first draft with the facts of the brief. Missing copy is marked, never invented. */
export function draftHtml(campaign, item) {
  const { name, goal, audience, cta = 'Get started', ctaLink = '/register', base } = campaign;
  const button = `<p><strong><a href="${esc(ctaLink)}">${esc(cta)}</a></strong></p>`;
  const todo = (what) => `<p>[To write: ${esc(what)}]</p>`;
  const meta = { title: item.title, description: goal, campaign: campaign.id, robots: 'noindex' };
  const body = {
    landing: [`<h1>${esc(name)}</h1><p>${esc(goal)}</p>${button}`, `<h2>Made for ${esc(audience)}</h2>${todo(`three benefits for ${audience}`)}`, `<h2>Questions</h2><p><a href="${base}/faq">Read the answers</a></p>`],
    faq: [`<h1>${esc(item.title)}</h1><div class="sv-accordion faq">${['What is it?', 'Who is it for?', 'What does it cost?', 'How do I start?'].map((q, i) => `<div><div><p>${q}</p></div><div>${[`<p>${esc(goal)}</p>`, `<p>${esc(audience)}</p>`, todo('price or offer'), button][i]}</div></div>`).join('')}</div>`],
    thanks: [`<h1>Thank you</h1>${todo('what happens next, and when')}<p><a href="${base}">Back to ${esc(name)}</a></p>`],
    fragment: [`<h2>${esc(name)}</h2><p>${esc(goal)}</p><p><strong><a href="${base}">${esc(cta)}</a></strong></p>`],
  };
  let kind = 'landing';
  if (item.kind === 'fragment') kind = 'fragment'; else if (item.path.endsWith('/faq')) kind = 'faq'; else if (item.path.endsWith('/thank-you')) kind = 'thanks';
  return wrap(body[kind], meta);
}

const teaserOf = (campaign) => campaign.items.find((i) => i.kind === 'fragment');
const hasTeaser = (page, teaser) => page.links.some((l) => l.href.endsWith(teaser.path));

/** Creates missing drafts and puts the teaser on the pages to update. Existing pages are never overwritten. */
export async function createDrafts(site, run, campaign) {
  const teaser = teaserOf(campaign);
  const draft = async (item) => {
    const path = docPath(item.path);
    if (item.kind === 'update') {
      const page = site.byPath.get(path);
      if (!page) return; // not in the loaded folder: stays planned
      if (teaser && !hasTeaser(page, teaser)) {
        const copy = page.clone();
        const sec = copy.main.ownerDocument.createElement('div');
        sec.innerHTML = `<div class="fragment"><div><div><a href="${site.client.viewUrl(teaser.path)}">${esc(teaser.title)}</a></div></div></div>`;
        copy.main.insertBefore(sec, copy.metaBlock?.parentElement || null);
        await run.write(path, copy.html, { expected: page.fingerprint });
      }
      item.status = 'drafted';
    } else {
      const free = await site.client.getHtml(path) === null;
      if (free) await run.write(path, draftHtml(campaign, item));
      item.status = free ? 'drafted' : 'exists already';
    }
  };
  // One failed page does not stop the others, and what was created is remembered.
  const failed = [];
  await pool(campaign.items.filter((i) => i.status === 'planned'), 5, (item) => draft(item).catch((e) => { failed.push(`${item.path}: ${e.message}`); }));
  await saveCampaign(site.client, campaign);
  if (failed.length) throw new Error(`Not drafted: ${failed.join('; ')}`);
}

/** Drafts that were undone or deleted since are planned again. Returns the drafted pages as Map(path → html). */
export async function syncDrafts(site, campaign) {
  const found = new Map(); const teaser = teaserOf(campaign);
  await pool(campaign.items.filter((i) => i.status !== 'planned'), 5, async (item) => {
    const path = docPath(item.path);
    if (item.kind === 'update') {
      const page = site.byPath.get(path);
      if (item.status === 'drafted' && page && teaser && !hasTeaser(page, teaser)) item.status = 'planned';
      return;
    }
    const html = await site.client.getHtml(path);
    if (html === null) item.status = 'planned'; else found.set(item.path, html);
  });
  return found;
}

export const openCopy = (page) => page.chunks.filter((c) => c.text.startsWith('[To write:')).map((c) => c.text.slice(11, -1));

export async function bundle(client, campaign) {
  const items = campaign.items.filter((i) => i.status !== 'planned');
  for (const i of items) await client.preview(i.path);
  await client.addToSnapshot(campaign.snapshot, campaign.name, items.map((i) => docPath(i.path)));
  items.forEach((i) => { i.status = 'in snapshot'; });
  await saveCampaign(client, campaign);
}
