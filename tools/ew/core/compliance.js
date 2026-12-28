/* Site Compliance Report: the same checks on every page, a score per folder, a trend, batch fixes. */
import { brokenLinks } from './impact.js';
import { STORE } from './client.js';

const HISTORY = `${STORE}/compliance-history.json`;
const VAGUE = /^(click here|here|read more|learn more|more|link|this page)$/i;
const clip = (s, n = 90) => (s.length > n ? `${s.slice(0, n)}…` : s);

export const RULES = [
  { id: 'title', name: 'Title missing or over 70 characters', weight: 3, check: (p) => (!p.meta.title && !p.h1 && 'No title') || (p.title.length > 70 && `${p.title.length} characters`) },
  { id: 'description', name: 'Description missing', weight: 3, fix: 'auto', check: (p) => !p.description && 'No description' },
  { id: 'description-length', name: 'Description over 160 characters', weight: 1, check: (p) => p.description.length > 160 && `${p.description.length} characters` },
  { id: 'h1', name: 'Not exactly one main heading', weight: 3, check: (p) => { const n = p.headings.filter((h) => h.level === 1).length; return n !== 1 && `${n} main headings`; } },
  { id: 'heading-order', name: 'Heading level skipped', weight: 2, check: (p) => { let last = 0; for (const h of p.headings) { if (last && h.level > last + 1) return `“${clip(h.text, 50)}” jumps from ${last} to ${h.level}`; last = h.level; } return false; } },
  { id: 'alt', name: 'Image without alternative text', weight: 3, fix: 'assistant', check: (p) => { const n = p.images.filter((i) => !i.alt).length; return n && `${n} of ${p.images.length} images`; } },
  { id: 'link-text', name: 'Link text says nothing about the target', weight: 1, fix: 'assistant', check: (p) => { const l = p.links.filter((x) => VAGUE.test(x.text)); return l.length > 0 && `${l.length} links, such as “${l[0].text}”`; } },
  { id: 'empty-link', name: 'Link without text', weight: 2, check: (p) => { const n = p.links.filter((l) => !l.text && !l.el.querySelector('img')).length; return n > 0 && `${n} links`; } },
  { id: 'broken-link', name: 'Link to a page that does not exist', weight: 3, check: (p, ctx) => { const b = ctx.broken.get(p.path); return b && `${b.length} links, such as ${b[0].href}`; } },
  { id: 'jsonld', name: 'No structured data', weight: 1, fix: 'agent-view', check: (p) => !p.meta['json-ld'] && 'No JSON-LD' },
];

const TOTAL = RULES.reduce((n, r) => n + r.weight, 0);
export const folderOf = (path) => (path.split('/').length > 2 ? `/${path.split('/')[1]}/` : '/');

/** `known` confirms addresses that exist without being an authored page. */
export function runChecks(site, { known, at = Date.now() } = {}) {
  const broken = Map.groupBy(brokenLinks(site, known), (b) => b.from);
  const pages = site.pages.filter((p) => !/\/(nav|footer)[\w-]*$/.test(p.path) && !p.main.querySelector('div.da-form')).map((p) => {
    const issues = RULES.flatMap((r) => { const detail = r.check(p, { broken }); return detail ? [{ rule: r.id, detail }] : []; });
    const lost = issues.reduce((n, i) => n + RULES.find((r) => r.id === i.rule).weight, 0);
    return { path: p.path, title: p.title, folder: folderOf(p.path), issues, score: Math.round(100 * (1 - lost / TOTAL)) };
  });
  const avg = (list) => (list.length ? Math.round(list.reduce((n, p) => n + p.score, 0) / list.length) : 0);
  const byRule = RULES.map((r) => ({ ...r, count: pages.filter((p) => p.issues.some((i) => i.rule === r.id)).length }));
  const byFolder = Object.entries(Object.groupBy(pages, (p) => p.folder))
    .map(([folder, list]) => ({ folder, pages: list.length, score: avg(list), issues: list.reduce((n, p) => n + p.issues.length, 0) }))
    .sort((a, b) => a.score - b.score);
  return { at: new Date(at).toISOString(), score: avg(pages), pages, byRule, byFolder };
}

export const loadHistory = async (client) => (await client.getJson(HISTORY)) || [];

export async function saveReport(client, report) {
  const history = (await loadHistory(client)).filter((h) => h.at.slice(0, 10) !== report.at.slice(0, 10));
  history.push({ at: report.at, score: report.score, pages: report.pages.length, rules: Object.fromEntries(report.byRule.map((r) => [r.id, r.count])) });
  await client.putJson(HISTORY, history.slice(-104));
  return history;
}

/** First real sentences of the page, cut at a sentence or word end. */
export function suggestDescription(page) {
  const p = page.chunks.find((c) => c.tag === 'p' && c.text.length > 60 && /[.!?]$/.test(c.text));
  if (!p) return '';
  let out = '';
  for (const s of p.text.match(/[^.!?]+[.!?]+/g) || [p.text]) { if ((out + s).trim().length > 155) break; out += s; }
  return out.trim() || `${p.text.slice(0, 152).replace(/\s+\S*$/, '')}…`;
}
