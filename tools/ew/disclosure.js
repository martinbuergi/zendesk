import { app, h, live, table, badge, button, busy, field, select, toast, plural, stat, pageLink, download, dialog, when } from './ui/ui.js';
import { disclosureRows, loadReviews, markReviewed, suggestLabel, evidence, LABEL_KEY } from './core/disclosure.js';
import { listRuns, isChat } from './core/ledger.js';

const TONE = { reviewed: 'good', 'not reviewed': 'bad', 'changed since review': 'warn' };

app({
  title: 'AI Disclosure',
  intro: 'Where AI wrote text that visitors see, who checked it, and which pages carry a label.',
  async setup(ctx) {
    const { client, site } = ctx;
    const runs = await listRuns(client); let reviews = await loadReviews(client);
    let show = 'ai'; const picked = new Set();
    const all = () => disclosureRows(site, runs, reviews);
    const need = () => { if (!picked.size) throw new Error('Select pages first.'); return [...picked]; };
    const detail = (r) => dialog({ title: r.title, wide: true, ok: 'Close', cancel: null, body: [h('p', { class: 'dim' }, r.unsure ? `Up to ${r.share}% of the visible text comes from AI. Some was found after a chat turn and may be a person’s.` : `${r.share}% of the visible text comes from AI.`), h('ul', { class: 'plain' }, r.runs.map((x) => h('li', null, h('b', null, x.title), ` · ${x.model || 'model not recorded'} · started by ${x.user} · ${when(x.startedAt)}`))), h('h3', null, r.unsure ? 'Possible AI text still on the page' : 'AI text still on the page'), r.still.length ? r.still.map((t) => h('p', null, h('mark', null, t))) : h('p', { class: 'dim' }, 'None in the visible text. The run changed settings, or people rewrote it.')] });
    const view = live(() => {
      const rows = all(); const ai = rows.filter((r) => r.touched); const list = rows.filter((r) => ({ ai: r.touched, open: r.touched && r.state !== 'reviewed', unlabelled: r.share > 0 && !r.label, all: true }[show]));
      return [
        h('div', { class: 'stats' }, stat(ai.length, `of ${rows.length} pages touched by AI`), stat(ai.filter((r) => r.state !== 'reviewed').length, 'without a current review'), stat(ai.filter((r) => r.share > 0 && !r.label).length, 'with AI text but no label'), stat(ai.filter((r) => r.label).length, 'labelled')),
        h('div', { class: 'bar' }, field('Show', select([['ai', 'Touched by AI'], ['open', 'Needs review'], ['unlabelled', 'AI text without a label'], ['all', 'All pages']], show, (v) => { show = v; picked.clear(); view.update(); })), h('span', { class: 'push' }),
          button('Mark as reviewed', busy(async () => { const p = need(); reviews = await markReviewed(site, p); picked.clear(); view.update(); toast(`${plural(p.length, 'page')} marked as reviewed by ${client.user}.`); }), 'primary'),
          button('Add label…', busy(async () => { const p = need(); const v = h('select', null, h('option', { value: '' }, 'By share: under 50% assisted, else generated'), h('option', { value: 'ai-assisted' }, 'AI-assisted'), h('option', { value: 'ai-generated' }, 'AI-generated')); const ok = await dialog({ title: `Label ${plural(p.length, 'page')}`, ok: 'Add label', body: [field('Label', v), h('p', { class: 'dim' }, `Saved as the page setting “${LABEL_KEY}”. The site needs a line of code to show it to visitors. Pages are saved, not published.`)], onOk: async () => { await ctx.change({ title: `Label ${plural(p.length, 'page')} as AI content`, skill: 'ai-disclosure' }, async (run) => { for (const path of p) { const page = site.byPath.get(path); const copy = page.clone(); copy.setMeta(LABEL_KEY, v.value || suggestLabel(rows.find((r) => r.path === path))); await run.write(path, copy.html, { expected: page.fingerprint }); } }); const { loadSite } = await import('./core/page.js'); const checked = rows.filter((r) => p.includes(r.path) && r.state === 'reviewed').map((r) => r.path); if (checked.length) await markReviewed(await loadSite(client, { root: ctx.root }), checked); return true; } }); if (ok) { toast('Labels added.'); await ctx.reload(); } })),
          button('Export evidence', () => { const e = evidence(all(), client); download(`ai-disclosure-${e.exportedAt.slice(0, 10)}.json`, JSON.stringify(e, null, 2), 'application/json'); toast(`${plural(e.pages.length, 'page')} exported.`); })),
        table({ rows: list, selected: picked, onRow: detail, none: 'No recorded AI text here. Only runs in the Agent Ledger count.', columns: [
          { label: 'Page', get: (r) => r.title, cell: (r) => [pageLink(ctx, r.path, r.title), h('div', { class: 'dim small' }, r.path)] }, { label: 'AI text', num: true, get: (r) => r.share, cell: (r) => (r.touched && !r.share ? 'settings only' : `${r.unsure ? 'up to ' : ''}${r.share}%`) },
          { label: 'From', cell: (r) => [...new Set(r.runs.map((x) => isChat(x) ? 'chat turn, may include people' : x.skill || 'assistant'))].join(', ') }, { label: 'Review', get: (r) => r.state, cell: (r) => [badge(r.state, TONE[r.state]), r.review && h('div', { class: 'dim small' }, `${r.review.by}, ${when(r.review.at)}`)] }, { label: 'Label', get: (r) => r.label, cell: (r) => (r.label ? badge(r.label, 'info') : h('span', { class: 'dim' }, 'none')) }] }),
      ];
    });
    return view;
  },
});
