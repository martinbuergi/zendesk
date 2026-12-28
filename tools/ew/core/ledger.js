/*
 * Agent Ledger: every write by an agent or an extension belongs to a run.
 * Before the first write to a page we save a version labelled with the run id.
 * After it we keep a fingerprint, so undo can tell whether somebody edited the page since.
 */
import { Page, diffChunks, docPath, loadSite, pool } from './page.js';
import { STORE } from './client.js';

const RUNS = `${STORE}/runs`;
const runFile = (id) => `${RUNS}/${id}.json`;
const textOf = (page) => page.chunks.map((c) => c.text);

export const newId = (now = Date.now()) => `${new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${Math.random().toString(36).slice(2, 6)}`;

export class Run {
  constructor(client, data) { this.client = client; this.data = data; }

  /** Saves in order; calls that arrive during a save share the next one. */
  save() {
    if (!this.queued) {
      this.queued = (this.saving || Promise.resolve()).catch(() => {}).then(() => {
        this.queued = null;
        this.saving = this.client.putJson(runFile(this.data.id), this.data);
        return this.saving;
      });
    }
    return this.queued;
  }

  /** Writes many pages, a few at a time. items: [{ path, html, expected }] */
  writeAll(items) { return pool(items, 5, ({ path, html, expected }) => this.write(path, html, { expected })); }

  async before(path, action, html) {
    const known = this.data.pages.find((p) => p.path === path);
    if (known) return known;
    const entry = { path, action, beforeFp: html === null ? null : new Page(path, html).fingerprint };
    if (html !== null) {
      const label = `Before run ${this.data.id}`;
      const [version, status] = await Promise.all([
        action === 'delete' ? null : this.client.createVersion(path, label).catch(() => null),
        this.client.status(path).catch(() => ({})),
      ]);
      entry.wasLive = Boolean(status.live);
      if (version) entry.version = { id: version.id, url: version.url, label };
      else {
        // No version to go back to (deleted page, or history not available): keep our own copy.
        entry.backup = `${STORE}/backup/${this.data.id}${path}`;
        await this.client.putHtml(entry.backup, html);
      }
    }
    this.data.pages.push(entry);
    return entry;
  }

  /** Writes a page. `expected` (a fingerprint) refuses the write when the page changed meanwhile. */
  async write(rawPath, html, { expected } = {}) {
    const path = docPath(rawPath);
    const old = await this.client.getHtml(path);
    const oldPage = old === null ? null : new Page(path, old);
    if (expected && oldPage?.fingerprint !== expected) {
      throw new Error(`${path} was changed by someone else. Reload it before writing.`);
    }
    const entry = await this.before(path, old === null ? 'create' : 'update', old);
    await this.client.putHtml(path, html);
    // Read back: the store may normalise the markup, and undo compares with what is stored.
    const now = new Page(path, (await this.client.getHtml(path)) ?? html);
    const { added, removed } = diffChunks(oldPage ? textOf(oldPage) : [], textOf(now));
    entry.afterFp = now.fingerprint;
    entry.added = [...new Set([...(entry.added || []), ...added])];
    entry.removed = [...new Set([...(entry.removed || []), ...removed])];
    entry.at = new Date().toISOString();
    await this.save();
    this.onPage?.(this.data.pages.length);
    return entry;
  }

  async remove(rawPath) {
    const path = docPath(rawPath);
    const old = await this.client.getHtml(path);
    if (old === null) return null;
    const entry = await this.before(path, 'delete', old);
    if (entry.action !== 'delete') entry.action = 'delete';
    await this.client.remove(path);
    entry.afterFp = null;
    await this.save();
    this.onPage?.(this.data.pages.length);
    return entry;
  }

  async finish(extra = {}) {
    Object.assign(this.data, { status: 'done', endedAt: new Date().toISOString() }, extra);
    await this.save();
    return this.data;
  }
}

/** `kind` is "agent" when a model wrote the content, "tool" for rule-based changes a person started. */
export async function startRun(client, {
  title, skill = '', prompt = '', model = '', kind = 'agent', user,
}) {
  const run = new Run(client, {
    id: newId(), title, skill, prompt, model, kind, user: user || client.user, startedAt: new Date().toISOString(), status: 'running', pages: [],
  });
  await run.save();
  return run;
}

/** Runs found by comparing pages around a chat turn: the assistant or a person made the changes. */
export const CHAT_TITLE = 'Changes during a chat turn';
export const isChat = (run) => run?.source === 'chat';

export async function openRun(client, id) {
  const data = await client.getJson(runFile(id));
  if (!data) throw new Error(`Run ${id} not found`);
  return new Run(client, data);
}

export async function listRuns(client) {
  const files = (await client.list(RUNS)).filter((f) => f.ext === 'json');
  const runs = await Promise.all(files.map((f) => client.getJson(f.path)));
  // Runs saved under an older title get the current one.
  runs.forEach((r) => { if (isChat(r)) r.title = CHAT_TITLE; });
  return runs.filter((r) => r?.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function beforeHtml(client, entry) {
  if (entry.version) return client.getVersion(entry.path, entry.version);
  if (entry.backup) return client.getHtml(entry.backup);
  return null;
}

/** What undo would do per page: restore, remove, conflict (edited since) or nothing. */
export async function planUndo(client, run) {
  return Promise.all(run.pages.map(async (entry) => {
    const current = await client.getHtml(entry.path);
    const fp = current === null ? null : new Page(entry.path, current).fingerprint;
    let step = entry.action === 'create' ? 'remove' : 'restore';
    if (fp === entry.beforeFp) step = 'nothing';
    else if (fp !== entry.afterFp) step = 'conflict';
    const later = (await listRunsCached(client)).filter((r) => r.id !== run.id && r.status !== 'undone' && r.startedAt > run.startedAt && r.pages.some((p) => p.path === entry.path));
    // A page the run created may have been published since: undo must be able to take it offline.
    const liveNow = entry.action === 'create' && Boolean((await client.status(entry.path).catch(() => ({}))).live);
    return { ...entry, step, current, liveNow, later: later.map((r) => r.title) };
  }));
}

// One listing per undo plan is enough; pages of a plan ask at the same moment.
let cache;
function listRunsCached(client) {
  if (!cache || cache.client !== client || Date.now() - cache.at > 2000) cache = { client, at: Date.now(), runs: listRuns(client) };
  return cache.runs;
}

/** `force` lists conflict pages the person chose to restore anyway. */
export async function undoRun(client, run, { force = [], republish = false } = {}) {
  const plan = await planUndo(client, run);
  const results = [];
  await pool(plan, 5, async (entry) => {
    const { path, step } = entry;
    if (step === 'nothing' || (step === 'conflict' && !force.includes(path))) {
      results.push({ path, result: step === 'nothing' ? 'already as before' : 'kept, edited since' });
    } else if (entry.action === 'create') {
      await client.createVersion(path, `Before undo of ${run.id}`).catch(() => null);
      await client.remove(path);
      if (republish) await client.unpublish(path);
      results.push({ path, result: 'removed' });
    } else {
      const html = await beforeHtml(client, entry);
      if (html === null) results.push({ path, result: 'failed: earlier version not found' });
      else {
        if (entry.current !== null) await client.createVersion(path, `Before undo of ${run.id}`).catch(() => null);
        await client.putHtml(path, html);
        if (republish && entry.wasLive) await client.publish(path);
        results.push({ path, result: 'restored' });
      }
    }
  });
  const failed = results.some((r) => r.result.startsWith('failed') || r.result.startsWith('kept'));
  Object.assign(run, {
    status: failed ? 'partly undone' : 'undone', undo: { by: client.user, at: new Date().toISOString(), results },
  });
  await client.putJson(runFile(run.id), run);
  cache = null;
  return results;
}

export async function decide(client, run, decision) {
  run.decision = { status: decision, by: client.user, at: new Date().toISOString() };
  await client.putJson(runFile(run.id), run);
}

/**
 * Records what the workspace assistant changed. The editor only tells us that a chat turn ended,
 * so we compare the pages with the copy taken before the turn.
 */
export async function recordTurn(client, baseline, { status, sessionId, turnId }, root = '/') {
    const now = await loadSite(client, { root, skip: [] });
  const run = new Run(client, {
    id: newId(), title: CHAT_TITLE, skill: '', prompt: '', model: '', kind: 'agent', source: 'chat', sessionId, turnId, turnStatus: status, user: client.user, startedAt: new Date().toISOString(), status: 'done', pages: [],
  });
  const paths = new Set([...baseline.byPath.keys(), ...now.byPath.keys()]);
  for (const path of paths) {
    const old = baseline.byPath.get(path);
    const cur = now.byPath.get(path);
    if (old?.fingerprint !== cur?.fingerprint) {
      let action = 'update';
      if (!old) action = 'create'; else if (!cur) action = 'delete';
      const entry = { path, action, beforeFp: old?.fingerprint ?? null, afterFp: cur?.fingerprint ?? null };
      Object.assign(entry, diffChunks(old ? textOf(old) : [], cur ? textOf(cur) : []));
      if (old) {
        entry.backup = `${STORE}/backup/${run.data.id}${path}`;
        await client.putHtml(entry.backup, old.html);
      }
      run.data.pages.push(entry);
    }
  }
  if (run.data.pages.length) await run.finish();
  return { run: run.data.pages.length ? run.data : null, baseline: now };
}
