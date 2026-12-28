/* AI Disclosure: how much of a page came from AI, who checked it, and the label visitors see. */
import { STORE } from './client.js';
import { newId, isChat } from './ledger.js';

const FILE = `${STORE}/reviews.json`;
export const LABEL_KEY = 'ai-disclosure';
export const loadReviews = async (client) => (await client.getJson(FILE)) || {};

export function disclosureRows(site, runs, reviews) {
  // Oldest first: later runs decide about text that several runs touched.
  const ai = runs.filter((r) => r.kind === 'agent' && r.status !== 'undone' && r.status !== 'running').reverse();
  return site.pages.map((page) => {
    const mine = ai.flatMap((r) => r.pages.filter((p) => p.path === page.path).map((entry) => ({ run: r, entry })));
    const written = new Set(mine.flatMap((m) => m.entry.added || []));
    const chunks = page.chunks.map((c) => c.text);
    const size = (l) => l.reduce((n, t) => n + t.length, 0);
    const still = chunks.filter((t) => written.has(t));
    const share = size(chunks) ? Math.round(100 * size(still) / size(chunks)) : 0;
    const review = reviews[page.path];
    let state = 'no AI text';
    if (mine.length) {
      state = 'not reviewed';
      if (review) state = review.fingerprint === page.fingerprint ? 'reviewed' : 'changed since review';
    }
    return {
      path: page.path, title: page.title, share, still, unsure: mine.some((m) => isChat(m.run)), runs: mine.map((m) => m.run), state, review, label: page.meta[LABEL_KEY] || '', touched: mine.length > 0,
    };
  }).sort((a, b) => b.share - a.share || Number(b.touched) - Number(a.touched) || a.path.localeCompare(b.path));
}

export async function markReviewed(site, paths) {
  const { client } = site;
  const reviews = await loadReviews(client);
  paths.forEach((p) => { reviews[p] = { by: client.user, at: new Date().toISOString(), fingerprint: site.byPath.get(p).fingerprint }; });
  await client.putJson(FILE, reviews);
  return reviews;
}

export const suggestLabel = (row) => (row.share >= 50 ? 'ai-generated' : 'ai-assisted');

/** Evidence for an auditor: per page the share, the runs behind it, the review and the label. */
export const evidence = (rows, client) => ({
  id: newId(),
  site: `${client.org}/${client.site}`,
  exportedAt: new Date().toISOString(),
  exportedBy: client.user,
  method: 'Share = characters of visible text added by recorded AI runs and still unchanged on the page. Where authorCertain is false, the text may come from a person who edited during a chat turn.',
  pages: rows.filter((r) => r.touched).map((r) => ({
    path: r.path, title: r.title, aiSharePercent: r.share, authorCertain: !r.unsure, label: r.label || null, review: r.review ? { by: r.review.by, at: r.review.at, stillCurrent: r.state === 'reviewed' } : null, runs: r.runs.map((x) => ({ id: x.id, title: x.title, model: x.model || null, authorCertain: !isChat(x), startedBy: x.user, at: x.startedAt })),
  })),
});
