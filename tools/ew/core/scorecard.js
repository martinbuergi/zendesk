/* Agent Scorecard: which skills save work, measured from the ledger. */
import { Page } from './page.js';
import { isChat } from './ledger.js';
import { STORE } from './client.js';

const PRICES = `${STORE}/prices.json`;
/** Price per million tokens and model: { model: [input, output] }. Empty until somebody enters it. */
export const loadPrices = async (client) => (await client.getJson(PRICES)) || {};
export const savePrices = (client, prices) => client.putJson(PRICES, prices);

export function runCost(run, prices) {
  const p = prices[run.model];
  if (!run.usage || !p) return null;
  return (run.usage.input * p[0] + run.usage.output * p[1]) / 1e6;
}

const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

/** Pages of approved runs that people changed afterwards. */
async function editedAfter(client, run) {
  if (run.decision?.status !== 'approved') return 0;
  const now = await Promise.all(run.pages.map(async (e) => { const html = await client.getHtml(e.path); return html === null ? null : new Page(e.path, html).fingerprint; }));
  return now.filter((fp, i) => fp !== run.pages[i].afterFp).length;
}

export async function scorecard(client, runs, prices, { days = 0, now = Date.now() } = {}) {
  const list = runs.filter((r) => r.kind === 'agent' && r.status !== 'running' && (!days || now - new Date(r.startedAt).getTime() < days * 864e5));
  const edited = new Map(await Promise.all(list.map(async (r) => [r.id, await editedAfter(client, r)])));
  const sum = (name, rs) => {
    const undone = rs.filter((r) => /undone/.test(r.status));
    const approved = rs.filter((r) => r.decision?.status === 'approved' && !undone.includes(r));
    const decided = approved.length + undone.length;
    const pagesApproved = approved.reduce((n, r) => n + r.pages.length, 0);
    const waits = rs.filter((r) => r.decision || r.undo).map((r) => new Date((r.decision || r.undo).at) - new Date(r.endedAt || r.startedAt));
    const costs = rs.map((r) => runCost(r, prices)).filter((c) => c !== null);
    const cost = costs.reduce((a, b) => a + b, 0);
    return {
      name,
      unsure: rs.some(isChat),
      runs: rs.length,
      pages: rs.reduce((n, r) => n + r.pages.length, 0),
      decided,
      accepted: decided ? Math.round(100 * approved.length / decided) : null,
      undone: undone.length,
      edited: pagesApproved ? Math.round(100 * approved.reduce((n, r) => n + edited.get(r.id), 0) / pagesApproved) : null,
      review: median(waits),
      cost: costs.length ? cost : null,
      costKnown: costs.length,
      perPage: costs.length && pagesApproved ? cost / pagesApproved : null,
    };
  };
  const groups = Object.entries(Object.groupBy(list, (r) => isChat(r) ? 'Chat turns (may include edits by people)' : r.skill || 'Assistant without a skill')).map(([k, rs]) => sum(k, rs)).sort((a, b) => b.runs - a.runs);
  return { total: sum('All', list), groups };
}

/** Plain advice from the numbers; small samples get none. */
export function advice(g) {
  if (g.unsure) return 'Not judged: the editor does not say who made the changes';
  if (g.decided < 3) return 'Too few decisions to judge';
  if (g.accepted < 60) return 'Rework the skill: many runs were undone';
  if (g.edited !== null && g.edited > 50) return 'Accepted, but people rewrite much of it';
  if (g.accepted >= 90 && (g.edited ?? 0) < 20) return 'Reliable: consider lighter review';
  return 'Works, keep reviewing';
}
