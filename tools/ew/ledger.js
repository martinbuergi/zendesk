import { app, h, live, table, badge, button, busy, dialog, toast, when, plural, empty, stat, pageLink, webPath } from './ui/ui.js';
import { listRuns, planUndo, undoRun, decide, beforeHtml, recordTurn, isChat } from './core/ledger.js';
import { loadSite } from './core/page.js';

const TONE = { done: 'info', running: 'warn', undone: '', 'partly undone': 'warn' };
const STEP = { restore: ['will be restored', 'good'], remove: ['created by the run, will be removed', 'warn'], conflict: ['edited since', 'bad'], nothing: ['already as before', ''] };

function changes(entry) {
  const row = (a, b) => h('div', { class: 'diff', style: 'margin:6px 0' }, h('div', { class: a ? 'old' : '' }, a || ''), h('div', { class: b ? 'new' : '' }, b || ''));
  const { removed = [], added = [] } = entry;
  if (!removed.length && !added.length) return h('p', { class: 'dim small' }, 'No change in the visible text: page settings, links or images changed.');
  return Array.from({ length: Math.min(8, Math.max(removed.length, added.length)) }, (_, i) => row(removed[i], added[i]));
}

async function undo(ctx, run, redraw) {
  const { client } = ctx;
  const plan = await planUndo(client, run);
  const force = new Set();
  const live = plan.filter((p) => (p.wasLive || p.liveNow) && p.step !== 'nothing');
  const publish = h('input', { type: 'checkbox' });
  const compare = async (p) => {
    const { Page } = await import('./core/page.js');
    const texts = (html) => (html ? new Page(p.path, html).chunks.map((c) => c.text) : []);
    const meta = (html) => (html ? Object.entries(new Page(p.path, html).meta).map(([k, v]) => `${k}: ${v}`) : []);
    const [old, now] = [await beforeHtml(client, p), p.current];
    const { diffChunks } = await import('./core/page.js');
    const d = diffChunks([...texts(old), ...meta(old)], [...texts(now), ...meta(now)]);
    await dialog({ title: webPath(p.path), wide: true, ok: 'Close', cancel: null, body: [h('div', { class: 'diff' }, h('b', null, 'Before the run'), h('b', null, 'Now')), ...changes(d)] });
  };
  const done = await dialog({
    title: `Undo “${run.title}”?`,
    wide: true,
    ok: 'Undo run',
    danger: true,
    body: [
      h('p', null, `${plural(plan.filter((p) => p.step === 'restore' || p.step === 'remove').length, 'page')} can go back safely. Pages edited since the run are kept unless you tick them.`),
      h('ul', { class: 'plain' }, plan.map((p) => h('li', { class: 'bar', style: 'margin:0' },
        h('span', { style: 'flex:1' }, webPath(p.path), p.later.length ? h('span', { class: 'dim small' }, ` · also changed by “${p.later[0]}”`) : ''),
        badge(...STEP[p.step]),
        p.step !== 'nothing' && button('Compare', busy(() => compare(p)), 'plain'),
        p.step === 'conflict' && h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? force.add(p.path) : force.delete(p.path)) }), 'Restore anyway')))),
      live.length > 0 && h('p', { style: 'margin-top:14px' }, h('label', { class: 'check' }, publish, `Also update the public site: publish restored pages, take created pages offline (${plural(live.length, 'page')})`)),
    ],
    onOk: () => undoRun(client, run, { force: [...force], republish: publish.checked }),
  });
  if (done) { const n = done.filter((r) => /^(restored|removed)$/.test(r.result)).length; toast(`${plural(n, 'page')} restored, ${done.length - n} left as they are.`, done.some((r) => r.result.startsWith('failed'))); redraw(); }
}

app({
  title: 'Agent Ledger',
  intro: 'Every change an assistant or extension made, grouped by run. Compare, approve, or undo a whole run.',
  needs: 'store',
  async setup(ctx) {
    const { client } = ctx;
    let runs = await listRuns(client);
    let open = null;
    const refresh = async () => { runs = await listRuns(client); open = open && runs.find((r) => r.id === open.id); view.update(); };
    const detail = () => open && h('div', { class: 'card' },
      h('div', { class: 'bar', style: 'margin-top:0' }, h('h2', { style: 'margin:0;flex:1' }, open.title),
        open.status === 'done' && !open.decision && button('Approve', busy(async () => { await decide(client, open, 'approved'); await refresh(); toast('Run approved.'); }), 'primary'),
        ['done', 'partly undone'].includes(open.status) && button('Undo run…', busy(() => undo(ctx, open, refresh)), 'danger')),
      h('p', { class: 'dim' }, [open.user, open.skill && `skill ${open.skill}`, open.model, when(open.startedAt)].filter(Boolean).join(' · ')),
      open.prompt && h('p', null, `“${open.prompt}”`),
      isChat(open) && h('p', { class: 'dim small' }, 'Found by comparing pages before and after a chat turn. The editor does not say who made a change, so edits by people in the same minutes are included.'),
      open.undo && h('ul', { class: 'plain' }, open.undo.results.map((r) => h('li', null, `${webPath(r.path)}: ${r.result}`))),
      open.pages.map((p) => h('details', null, h('summary', null, pageLink(ctx, p.path), ' ', badge({ update: 'changed', create: 'created', delete: 'deleted' }[p.action])), changes(p))));
    const view = live(() => [
      h('div', { class: 'stats' }, stat(runs.length, 'runs'), stat(runs.reduce((n, r) => n + r.pages.length, 0), 'page changes'), stat(runs.filter((r) => r.status === 'done' && !r.decision).length, 'waiting for a decision'), stat(runs.filter((r) => /undone/.test(r.status)).length, 'undone')),
      detail(),
      table({
        rows: runs, key: (r) => r.id, none: 'No runs yet. Runs appear here when an assistant or an extension changes pages.', onRow: (r) => { open = r; view.update(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
        columns: [
          { label: 'Run', get: (r) => r.title, cell: (r) => [h('b', null, r.title), h('div', { class: 'dim small' }, isChat(r) ? 'by the assistant or a person' : r.skill ? `skill ${r.skill}` : { tool: 'extension', agent: 'assistant' }[r.kind])] },
          { label: 'Started by', get: (r) => r.user },
          { label: 'When', get: (r) => r.startedAt, cell: (r) => when(r.startedAt) },
          { label: 'Pages', num: true, get: (r) => r.pages.length },
          { label: 'Status', get: (r) => r.status, cell: (r) => badge(r.decision && r.status === 'done' ? `approved by ${r.decision.by}` : { done: 'to review' }[r.status] || r.status, r.decision && r.status === 'done' ? 'good' : TONE[r.status]) },
        ],
      })]);
    if (!ctx.actions) return view;
    // Record what the workspace assistant does while this app is open.
    const state = h('span', { class: 'dim small' });
    const can = ctx.capabilities?.chatTurnCompleted === 1 && ctx.actions.subscribeChatTurnCompleted;
    const folder = h('input', { value: localStorage.getItem('ew-watch') || '/drafts', size: 16 });
    let stop;
    const watch = button('Record assistant', busy(async () => {
      if (stop) { stop(); stop = null; watch.textContent = 'Record assistant'; state.textContent = ''; return; }
      localStorage.setItem('ew-watch', folder.value);
      state.textContent = 'Reading pages…';
      let base = await loadSite(client, { root: folder.value, skip: [] });
      state.textContent = `Recording chat turns in ${folder.value} (${plural(base.pages.length, 'page')}). Keep this app open.`;
      let queue = Promise.resolve();
      stop = ctx.actions.subscribeChatTurnCompleted((turn) => {
        queue = queue.then(async () => { const r = await recordTurn(client, base, turn, folder.value); base = r.baseline; if (r.run) { toast(`${plural(r.run.pages.length, 'page')} changed during the chat turn.`); await refresh(); } }).catch((e) => toast(e.message, true));
      });
      watch.textContent = 'Stop recording';
      ctx.actions.showPanel?.('chat');
    }));
    return [can ? h('div', { class: 'bar' }, h('label', { class: 'field' }, 'Folder to record', folder), watch, state) : h('p', { class: 'dim small' }, 'This host does not report finished chat turns, so only runs of extensions and MCP tools are recorded.'), view];
  },
});
export { empty };
