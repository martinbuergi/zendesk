import { app, h, live, table, button, busy, field, select, stat, dialog, plural, empty } from './ui/ui.js';
import { scorecard, loadPrices, savePrices, advice } from './core/scorecard.js';
import { listRuns } from './core/ledger.js';

const pct = (v) => (v === null ? 'no data' : `${v}%`);
const money = (v) => (v === null ? 'no data' : `$${v.toFixed(2)}`);
const time = (ms) => { if (ms === null) return 'no data'; const m = Math.round(ms / 6e4); return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`; };

app({
  title: 'Agent Scorecard',
  intro: 'Which skills save work and which cause rework, measured from the runs in the Agent Ledger.',
  needs: 'store',
  async setup(ctx) {
    const { client } = ctx;
    const runs = await listRuns(client); let prices = await loadPrices(client); let days = 0;
    let data = await scorecard(client, runs, prices, { days });
    if (!data.total.runs) return empty('No assistant runs in the ledger yet.');
    const refresh = async () => { data = await scorecard(client, runs, prices, { days }); view.update(); };
    const editPrices = async () => {
      const models = [...new Set(runs.map((r) => r.model).filter(Boolean))];
      if (!models.length) throw new Error('No run has a model name, so there is no cost to calculate.');
      const i = models.map((m) => [m, h('input', { type: 'number', step: 'any', min: 0, value: String(prices[m]?.[0] ?? '') }), h('input', { type: 'number', step: 'any', min: 0, value: String(prices[m]?.[1] ?? '') })]);
      const ok = await dialog({ title: 'Prices per million tokens', ok: 'Save', body: i.map(([m, a, b]) => h('div', { class: 'bar' }, h('b', { style: 'flex:1' }, m), field('Input $', a), field('Output $', b))), onOk: async () => { prices = Object.fromEntries(i.filter(([, a, b]) => a.value && b.value).map(([m, a, b]) => [m, [Number(a.value), Number(b.value)]])); await savePrices(client, prices); return true; } });
      if (ok) await refresh();
    };
    const view = live(() => { const t = data.total; return [
      h('div', { class: 'bar' }, field('Period', select([['0', 'All time'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']], String(days), busy(async (v) => { days = Number(v?.target?.value ?? v); await refresh(); }))), h('span', { class: 'push' }), button('Prices…', busy(editPrices))),
      h('div', { class: 'stats' }, stat(t.runs, 'runs'), stat(pct(t.accepted), `accepted (${plural(t.decided, 'decision')})`), stat(pct(t.edited), 'of approved pages edited later'), stat(t.undone, 'runs undone'), stat(time(t.review), 'until a decision (median)'), stat(money(t.cost), 'spent on models')),
      table({ rows: data.groups, key: (g) => g.name, none: 'No runs in this period.', columns: [
        { label: 'Skill', get: (g) => g.name, cell: (g) => [h('b', null, g.name), h('div', { class: 'dim small' }, advice(g))] }, { label: 'Runs', num: true, get: (g) => g.runs }, { label: 'Pages', num: true, get: (g) => g.pages }, { label: 'Accepted', num: true, get: (g) => g.accepted ?? -1, cell: (g) => pct(g.accepted) }, { label: 'Edited later', num: true, get: (g) => g.edited ?? -1, cell: (g) => pct(g.edited) }, { label: 'Undone', num: true, get: (g) => g.undone }, { label: 'Decision after', num: true, get: (g) => g.review ?? -1, cell: (g) => time(g.review) }, { label: 'Cost', num: true, get: (g) => g.cost ?? -1, cell: (g) => money(g.cost) }, { label: 'Per approved page', num: true, get: (g) => g.perPage ?? -1, cell: (g) => money(g.perPage) }] }),
      h('details', { style: 'margin-top:20px' }, h('summary', null, 'How this is measured'), h('ul', null, h('li', null, 'Accepted: approved runs, divided by all runs that were approved or undone.'), h('li', null, 'Edited later: approved pages whose content is different today.'), h('li', null, 'Cost: tokens reported with a run, times the price you entered. Runs recorded from chat have no tokens.'))),
    ]; });
    return view;
  },
});
