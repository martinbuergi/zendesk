/* Fact Registry: approved facts, where they are used, where pages say something else. */
import { hash, matches } from './page.js';
import { STORE } from './client.js';

const FILE = `${STORE}/facts.json`;
export const loadFacts = async (client) => (await client.getJson(FILE)) || { facts: [], accepted: {} };
export const saveFacts = (client, data) => client.putJson(FILE, data);

const NUM = '\\d[\\d,.]*\\d|\\d';
const escRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `phrases`: one per line, "#" stands for the value, "a|b" for alternatives.
 * "#+ customers|companies" finds "32,000+ customers" and "80,000+ companies".
 */
export function phraseRegex(phrase) {
  const [before, after = ''] = phrase.split('#');
  const words = (s) => s.split('|').map((x) => escRx(x.trim()).replace(/\\\+/g, '\\+?').replace(/\s+/g, '\\s+')).join('|');
  const tail = after.match(/^(\+)?\s*(.*)$/);
  return new RegExp(`${before.trim() ? `(?:${words(before)})\\s*` : '(?<![\\d,.$])'}(${NUM})${tail[1] ? '\\+' : ''}${tail[2] ? `\\s+(?:${words(tail[2])})\\b` : ''}`, 'gi');
}

const same = (a, b) => a.replace(/[,\s]/g, '') === b.replace(/[,\s]/g, '');
const today = () => new Date().toISOString().slice(0, 10);

export function findUsages(fact, pages, accepted = {}) {
  const out = [];
  const expired = fact.expires && fact.expires < today();
  pages.filter((p) => !fact.skip || !matches(fact.skip, p.path)).forEach((page) => {
    const where = page.chunks.map((c) => c.text);
    Object.entries(page.meta).forEach(([k, v]) => { if (/description|title/.test(k)) where.push(v); });
    const seen = new Map();
    where.forEach((text) => fact.phrases.split('\n').filter((p) => p.includes('#')).forEach((phrase) => {
      for (const m of text.matchAll(phraseRegex(phrase))) {
        const key = hash(`${fact.id}|${page.path}|${text}|${m.index}`);
        if (!seen.has(key)) {
          let state = 'matches';
          if (!same(m[1], fact.value)) state = accepted[key] ? 'accepted' : 'differs';
          else if (expired) state = 'fact expired';
          seen.set(key, { key, path: page.path, title: page.title, text, found: m[1], match: m[0], index: m.index, state });
        }
      }
    }));
    out.push(...seen.values());
  });
  return out;
}

/** Replaces the value in the chosen usages. Only the number changes, the sentence stays. */
export function applyFact(fact, page, usages) {
  const copy = page.clone();
  let n = 0;
  usages.forEach((u) => {
    const fixed = u.match.replace(u.found, fact.value);
    const walk = (el) => [...el.childNodes].some((node) => {
      if (node.nodeType !== 3) return node.nodeType === 1 && walk(node);
      const text = node.textContent;
      const rx = new RegExp(escRx(u.match).replace(/\s+/g, '\\s+'));
      if (!rx.test(text)) return false;
      node.textContent = text.replace(rx, () => fixed);
      return true;
    });
    // The matching paragraph first; settings such as the description next.
    const chunk = copy.chunks.find((c) => c.text === u.text);
    if ((chunk && walk(chunk.el)) || (!chunk && copy.metaBlock && walk(copy.metaBlock))) n += 1;
  });
  return { page: copy, replaced: n };
}

const NOUNS = 'customers|companies|organizations|businesses|service teams|teams|employees|partners|apps|integrations|countries|languages';

/** Numbers about the same thing that appear on several pages: good candidates for a fact. */
export function suggestFacts(pages) {
  const groups = new Map();
  pages.forEach((page) => {
    const rx = new RegExp(`(${NUM})\\+\\s+((?:[a-z]+\\s+)?(?:${NOUNS}))\\b`, 'gi');
    for (const m of page.text.matchAll(rx)) {
      const noun = m[2].toLowerCase().match(new RegExp(`(${NOUNS})$`))[1];
      const g = groups.get(noun) || { noun, values: {}, pages: new Set() };
      g.values[m[1]] = (g.values[m[1]] || 0) + 1;
      g.pages.add(page.path);
      groups.set(noun, g);
    }
  });
  return [...groups.values()].filter((g) => g.pages.size > 1)
    .map((g) => ({ noun: g.noun, pages: g.pages.size, values: Object.entries(g.values).sort((a, b) => b[1] - a[1]) }))
    .sort((a, b) => b.values.length - a.values.length || b.pages - a.pages);
}
