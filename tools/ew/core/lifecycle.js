/* Content Lifecycle: owner, review date and expiry per folder or page. */
import { matches } from './page.js';
import { STORE } from './client.js';

const FILE = `${STORE}/lifecycle.json`;
const DAY = 864e5;
export const day = (t) => new Date(t).toISOString().slice(0, 10);

export const loadRules = async (client) => (await client.getJson(FILE)) || { rules: [], pages: {} };
export const saveRules = (client, data) => client.putJson(FILE, data);

/** The most specific rule wins: the longest path before the first "*". */
export function ruleFor(data, path) {
  return data.rules.filter((r) => matches(r.path, path))
    .sort((a, b) => b.path.split('*')[0].length - a.path.split('*')[0].length)[0];
}

export function pageState(data, page, now = Date.now()) {
  const rule = ruleFor(data, page.path) || {};
  const own = data.pages[page.path] || {};
  const owner = own.owner || rule.owner || '';
  const every = Number(own.reviewEvery || rule.reviewEvery) || 0;
  const expires = own.expires || rule.expires || '';
  // Last sign of care: a recorded review, else the publication date, else the last save.
  const date = own.reviewedAt || page.meta['publication-date'] || page.info.lastModified;
  const checked = date ? new Date(date).getTime() : NaN;
  const due = every && checked ? checked + every * DAY : null;
  let state = 'ok';
  if (expires && new Date(expires).getTime() <= now) state = 'expired';
  else if (due && due <= now) state = 'overdue';
  else if ((due && due - now < 30 * DAY) || (expires && new Date(expires).getTime() - now < 30 * DAY)) state = 'due soon';
  else if (!every && !expires) state = 'no rule';
  return {
    path: page.path, title: page.title, owner, every, expires, state, reviewed: checked ? day(checked) : '', due: due ? day(due) : '', late: due && due < now ? Math.floor((now - due) / DAY) : 0,
  };
}

const ORDER = ['expired', 'overdue', 'due soon', 'no rule', 'ok'];
export const report = (data, pages, now) => pages.map((p) => pageState(data, p, now))
  .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.late - a.late || a.path.localeCompare(b.path));

export async function markReviewed(client, data, paths, now = Date.now()) {
  paths.forEach((p) => { data.pages[p] = { ...data.pages[p], reviewedAt: day(now), reviewedBy: client.user }; });
  await saveRules(client, data);
}

/** One message per owner, ready to send. */
export function digest(rows, client) {
  const open = rows.filter((r) => ['expired', 'overdue', 'due soon'].includes(r.state));
  return Object.entries(Object.groupBy(open, (r) => r.owner || 'No owner')).map(([owner, list]) => ({
    owner,
    count: list.length,
    text: [`Hello ${owner},`, '', `${list.length} of your pages need a look:`, ...list.map((r) => {
      const why = { expired: `expired on ${r.expires}`, overdue: `review was due ${r.due}`, 'due soon': r.due ? `review due ${r.due}` : `expires ${r.expires}` }[r.state];
      return `- ${r.title} (${why})\n  ${client.editUrl(r.path)}`;
    })].join('\n'),
  }));
}
