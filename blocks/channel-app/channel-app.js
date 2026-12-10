/**
 * channel-app — the page for a structured content record of model "channel-app": a screen in the
 * company's mobile app, drawn as one, in a phone-width frame.
 *
 * The record was generated from the home page. Its `order` lists the home page blocks it came
 * from (hp-hero, hp-stats …) and its fields are prefixed with those names (hp-hero-title,
 * hp-stats-items …; "." becomes "-"). Each one is drawn as a section of the screen, in order.
 */
import { createOptimizedPicture } from '../../scripts/aem.js';
import { readRecord } from '../da-form/sc-record.js';

function el(tag, className, ...kids) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== ''));
  return e;
}

const isHttps = (v) => typeof v === 'string' && /^https:\/\/\S+$/.test(v);
const isMedia = (v) => /\/media_[0-9a-f]+\.(jpe?g|png|webp|gif)$/i.test(new URL(v).pathname);

function image(src, alt, eager) {
  if (!isHttps(src)) return null;
  if (isMedia(src)) return createOptimizedPicture(src, alt, eager, [{ width: '750' }]);
  const img = el('img');
  img.src = src;
  img.alt = alt;
  img.loading = eager ? 'eager' : 'lazy';
  return img;
}

function button(cta, kind) {
  if (!cta?.label || !/^https?:\/\//.test(cta.url ?? '')) return null;
  const a = el('a', `button ${kind}`, cta.label);
  a.href = cta.url;
  return a;
}

/** The record's fields, grouped by the order item (section) they start with. */
function sections(record) {
  const prefixes = (Array.isArray(record.order) ? record.order : [])
    .filter((name) => typeof name === 'string' && name)
    .map((name) => ({ name, prefix: name.replace(/\./g, '-') }));
  const longestFirst = [...prefixes].sort((a, b) => b.prefix.length - a.prefix.length);
  const fields = new Map(prefixes.map(({ prefix }) => [prefix, {}]));
  Object.entries(record).forEach(([key, value]) => {
    const match = longestFirst.find(({ prefix }) => key.startsWith(`${prefix}-`));
    if (match) fields.get(match.prefix)[key.slice(match.prefix.length + 1)] = value;
  });
  return prefixes.map(({ prefix }) => ({ prefix, f: fields.get(prefix) }));
}

function drawSection({ prefix, f }, index) {
  const section = el('section', `channel-app-section channel-app-${prefix}`);
  const media = image(f.image, f.title ?? '', index === 0);
  if (media) section.append(el('div', 'channel-app-media', media));
  if (f.title) section.append(el(index === 0 ? 'h1' : 'h2', '', f.title));
  if (f.subtitle) section.append(el('p', 'channel-app-subtitle', f.subtitle));
  if (f.description) section.append(el('p', '', f.description));
  if (Array.isArray(f.items)) {
    const stats = el('ul', 'channel-app-stats');
    f.items.filter(Boolean).forEach((item) => {
      stats.append(el('li', '', el('strong', '', item.value), el('span', '', item.label)));
    });
    section.append(stats);
  }
  const ctas = el('div', 'channel-app-ctas', button(f.cta, 'primary'), button(f['secondary-cta'], 'secondary'));
  if (ctas.children.length) section.append(ctas);
  return section;
}

export default function decorate(block) {
  const record = readRecord(block);
  const status = el('div', 'channel-app-status', el('span', '', '9:41'));
  status.setAttribute('aria-hidden', 'true');
  const screen = el('div', 'channel-app-screen', ...sections(record).map(drawSection));
  block.replaceChildren(el('div', 'channel-app-phone', status, screen));
}
