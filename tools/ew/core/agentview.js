/* Agent View: a page the way a search or answer engine reads it. */
import { slug, webPath, localTarget } from './page.js';

const inline = (el) => [...el.childNodes].map((n) => {
  if (n.nodeType === 3) return n.textContent.replace(/\s+/g, ' ');
  if (n.nodeType !== 1) return '';
  const t = n.tagName;
  if (t === 'A') return n.querySelector('img') ? inline(n) : `[${inline(n).trim()}](${n.getAttribute('href')})`;
  if (t === 'STRONG' || t === 'B') return `**${inline(n).trim()}**`;
  if (t === 'EM' || t === 'I') return `*${inline(n).trim()}*`;
  if (t === 'IMG') return `![${n.getAttribute('alt') || ''}](${(n.getAttribute('src') || '').split('?')[0]})`;
  if (t === 'BR') return '\n';
  return inline(n);
}).join('');

export function toMarkdown(page) {
  const out = [];
  const walk = (el) => [...el.children].forEach((c) => {
    const t = c.tagName;
    if (c === page.metaBlock) return;
    if (/^H\d$/.test(t)) out.push(`${'#'.repeat(Number(t[1]))} ${inline(c).trim()}`);
    else if (t === 'UL' || t === 'OL') out.push([...c.children].map((li, i) => `${t === 'OL' ? `${i + 1}.` : '-'} ${inline(li).trim()}`).join('\n'));
    else if (t === 'DIV' && c.querySelector('p,h1,h2,h3,h4,h5,h6,ul,ol,div')) walk(c);
    else { const s = inline(c).trim(); if (s) out.push(s); }
  });
  walk(page.main);
  return out.join('\n\n');
}

const FAQ = /accordion|faq/;
export function faqs(page) {
  return page.blocks.filter((b) => FAQ.test(b.name) || b.variants.some((v) => FAQ.test(v)))
    .flatMap((b) => [...b.el.children].filter((r) => r.children.length > 1)
      .map((r) => ({ q: r.children[0].textContent.trim(), a: r.children[1].textContent.replace(/\s+/g, ' ').trim() })))
    .filter((f) => f.q && f.a);
}

export function pageType(page) {
  if (page.path === '/index') return 'Home';
  if (/^\/customer\/./.test(page.path)) return 'Customer story';
  if (/^\/(blog|newsroom)\/./.test(page.path)) return 'Article';
  if (/pricing/.test(page.path)) return 'Pricing';
  return 'Product or topic page';
}

const find = (page, rx) => page.chunks.find((c) => rx.test(c.text))?.text;
const cellText = (el) => (el ? [...(el.children.length ? el.children : [el])].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ') : '');
const blockText = (page, rx) => page.blocks.filter((b) => rx.test(b.name)).map((b) => [...b.el.children].map((r) => [...r.children].map(cellText).join(': ')).join('; ')).find(Boolean);
const Q = {
  what: ['What is this about?', (p) => p.chunks.find((c) => c.tag === 'p' && c.text.length > 60)?.text],
  who: ['Who is it for?', (p) => find(p, /\b(for|help(s|ing)?) (?:[a-z-]+ ){0,3}(teams|companies|businesses|agents|employees|customers|enterprises|startups|leaders)\b/i)],
  proof: ['Is there proof that it works?', (p) => find(p, /\d[\d.,]*\s?(%|x\b|\+|percent|million|M\b)/)],
  price: ['What does it cost?', (p) => find(p, /[$€£]\s?\d|\bfree trial\b|\bper (agent|month|user)\b/i)],
  start: ['How do I start?', (p) => p.links.find((l) => /\b(try|start|demo|buy|sign up|register|contact (us|sales)|find my solution)\b/i.test(l.text))?.text],
  fresh: ['How current is it?', (p) => p.meta['publication-date'] || p.meta['modified-date']],
  company: ['Which company is it about?', (p) => blockText(p, /facts/) || find(p, /\b(founded|headquarter|company|industry)\b/i)],
  challenge: ['Which problem was solved?', (p) => find(p, /\b(challenge|problem|struggl|before|needed)\b/i)],
  quote: ['Who says so, by name and role?', (p) => p.blocks.filter((b) => /quote/.test(b.name)).map((b) => cellText(b.el.children[0]?.children[1])).find(Boolean) || find(p, /[”"],? (says|said)/)],
};
const ASK = {
  Home: ['what', 'who', 'proof', 'price', 'start'],
  'Customer story': ['company', 'challenge', 'proof', 'quote', 'start', 'fresh'],
  Article: ['what', 'proof', 'quote', 'fresh'],
  Pricing: ['what', 'price', 'who', 'start'],
  'Product or topic page': ['what', 'who', 'proof', 'price', 'start'],
};

/** Word patterns, not a language model: tells whether an answer is on the page, not whether it is good. */
export const questions = (page) => ASK[pageType(page)].map((k) => ({ id: k, question: Q[k][0], answer: Q[k][1](page) || '' }));

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null));

export function buildJsonLd(page, { origin, name }) {
  const url = origin + webPath(page.path);
  const img = page.meta.image || page.images[0]?.src;
  const base = { name: page.title, description: page.description, url };
  const publisher = { '@type': 'Organization', name, url: `${origin}/` };
  const type = pageType(page);
  const list = [];
  if (type === 'Home') list.push(publisher, clean({ '@type': 'WebSite', ...base }));
  else if (type === 'Customer story' || type === 'Article') {
    list.push(clean({
      '@type': 'Article', headline: page.h1 || page.title, description: page.description, url, image: /^https?:/.test(img || '') ? img : undefined, datePublished: page.meta['publication-date'], publisher,
    }));
  } else list.push(clean({ '@type': 'WebPage', ...base, publisher }));
  const faq = faqs(page);
  if (faq.length) list.push({ '@type': 'FAQPage', mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
  const parts = webPath(page.path).split('/').filter(Boolean);
  if (parts.length > 1) {
    list.push({ '@type': 'BreadcrumbList', itemListElement: parts.map((x, i) => ({ '@type': 'ListItem', position: i + 1, name: i === parts.length - 1 ? page.title : x.replace(/-/g, ' '), item: `${origin}/${parts.slice(0, i + 1).join('/')}` })) });
  }
  return { '@context': 'https://schema.org', '@graph': list };
}

const BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'CCBot'];

/** Which AI crawlers robots.txt lets read `path`. The longest matching rule wins, allow wins a tie. */
export function botAccess(robots, path) {
  const groups = [];
  let cur;
  let rules = true;
  robots.split(/\r?\n/).forEach((line) => {
    const [, key, val] = line.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/) || [];
    if (!key) return;
    const k = key.toLowerCase();
    if (k === 'user-agent') {
      if (rules) { cur = { agents: [], rules: [] }; groups.push(cur); rules = false; }
      cur.agents.push(val.toLowerCase());
    } else if ((k === 'allow' || k === 'disallow') && cur) { rules = true; if (val) cur.rules.push([k, val]); }
  });
  return BOTS.map((bot) => {
    const own = groups.filter((g) => g.agents.includes(bot.toLowerCase()));
    const hits = (own.length ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules)
      .filter(([, v]) => new RegExp(`^${v.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}`).test(path))
      .sort((a, b) => b[1].length - a[1].length || (a[0] === 'allow' ? -1 : 1));
    return { bot, allowed: !hits.length || hits[0][0] === 'allow' };
  });
}

const DYNAMIC = /embed|form|fragment|video|search|modal|tabs|feed|stories/;
/** Blocks whose content usually arrives by script, so that crawlers without scripts miss it. */
export const hiddenBlocks = (page) => [...new Set(page.blocks.filter((b) => DYNAMIC.test(b.name)).map((b) => b.name))];

export function score(page) {
  const qs = questions(page);
  const answered = qs.filter((q) => q.answer).length / qs.length;
  const checks = [Boolean(page.description), page.headings.filter((h) => h.level === 1).length === 1, Boolean(page.meta['json-ld']), page.images.every((i) => i.alt)];
  return Math.round(60 * answered + 40 * (checks.filter(Boolean).length / checks.length));
}
export { slug, localTarget };
