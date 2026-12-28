/* Automations: when something happens to a page, run a check or hand a skill to the assistant. */
import { matches, Page, loadSite, webPath } from './page.js';
import { runChecks, RULES } from './compliance.js';
import { loadFacts, findUsages } from './facts.js';
import { findReferences } from './impact.js';
import { questions } from './agentview.js';
import { STORE } from './client.js';

const FILE = `${STORE}/automations.json`;
const RESULTS = `${STORE}/automation-results.json`;
export const EVENTS = ['previewed', 'published', 'unpublished', 'schedule'];

export const loadRules = async (client) => (await client.getJson(FILE)) || { rules: [], since: null };
export const saveRules = (client, data) => client.putJson(FILE, data);
export const loadResults = async (client) => (await client.getJson(RESULTS)) || [];
export const saveResults = (client, list) => client.putJson(RESULTS, list.slice(0, 500));

/** Each check returns findings; no findings means the page passed. */
export const CHECKS = {
  compliance: { name: 'Page quality', run: (site, page) => runChecks({ ...site, pages: [page] }).pages.flatMap((p) => p.issues.map((i) => `${RULES.find((r) => r.id === i.rule).name}: ${i.detail}`)) },
  facts: { name: 'Facts', run: async (site, page) => { const d = await loadFacts(site.client); return d.facts.flatMap((f) => findUsages(f, [page], d.accepted).filter((u) => u.state === 'differs').map((u) => `“${u.match}” differs from the approved ${f.value} (${f.name})`)); } },
  impact: { name: 'Links to this page', run: async (site, page) => (await findReferences(site, page.path)).map((r) => `${webPath(r.from)} still points here (${r.type})`) },
  agentview: { name: 'Answers for AI', run: (site, page) => questions(page).filter((q) => !q.answer).map((q) => `No answer to “${q.question}”`) },
};

export async function runRule(site, rule, event) {
  const page = site.byPath.get(event.path) || new Page(event.path, '');
  const base = { id: `${rule.id}|${event.at}|${event.path}`, rule: rule.name, ruleId: rule.id, event: event.event, path: event.path, by: event.user || '', at: event.at };
  if (rule.action.type === 'skill') {
    const prompt = rule.action.prompt.replaceAll('{page}', webPath(event.path));
    return { ...base, state: 'waiting for assistant', findings: [], prompt };
  }
  try {
    const findings = await CHECKS[rule.action.check].run(site, page);
    return { ...base, state: findings.length ? 'to review' : 'passed', findings };
  } catch (e) { return { ...base, state: 'failed', findings: [e.message] }; }
}

const DAY = 864e5;
const PERIOD = { daily: DAY, weekly: 7 * DAY };

/** Runs all active rules for the events since the last time. The runner and the app both call this. */
export async function processEvents(client, { site, now = Date.now() } = {}) {
  const data = await loadRules(client);
  const old = await loadResults(client);
  const known = new Set(old.map((r) => r.id));
  const active = data.rules.filter((r) => r.active);
  const events = await client.log('24h');
  const jobs = active.flatMap((rule) => events.filter((e) => e.event === rule.event && matches(rule.path, e.path)).map((event) => ({ rule, event })));
  let loaded = site;
  const due = active.filter((r) => r.event === 'schedule' && (!r.lastRun || now - new Date(r.lastRun).getTime() >= PERIOD[r.every || 'weekly']));
  const fresh = jobs.filter((j) => !known.has(`${j.rule.id}|${j.event.at}|${j.event.path}`));
  if (fresh.length || due.length) loaded ||= await loadSite(client);
  for (const rule of due) {
    const at = new Date(now).toISOString();
    loaded.pages.filter((p) => matches(rule.path, p.path)).forEach((p) => fresh.push({ rule, event: { event: 'schedule', path: p.path, at } }));
    rule.lastRun = at;
  }
  const results = [];
  for (const { rule, event } of fresh) results.push(await runRule(loaded, rule, event));
  if (results.length) await saveResults(client, [...results, ...old]);
  if (due.length) await saveRules(client, data);
  return results;
}
