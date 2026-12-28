/*
 * Offers the actions from /agent-actions.json to the visitor's AI assistant (WebMCP).
 * Load it late in scripts.js: import('/tools/ew/site/agent-actions.js').then((m) => m.start());
 * Does nothing in browsers without document.modelContext.
 */
const reply = (text) => ({ content: [{ type: 'text', text }] });
const labelOf = (el) => (el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.placeholder || el.name || '').replace(/[*\s]+/g, ' ').trim().toLowerCase();
const SECRET = /passw|card|iban|cvv|ssn/i;
const key = (label) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
const sameSite = (target) => typeof target === 'string' && /^\/(?!\/)/.test(target);

async function readPage(path) {
  const r = await fetch(path);
  if (!r.ok) return '';
  const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
  return doc.querySelector('main').textContent.replace(/\s+/g, ' ').trim().slice(0, 6000);
}

/** Fills allowed fields and leaves sending to the visitor. */
export function fillForm(root, allowed, values) {
  const done = [];
  root.querySelectorAll('form input, form select, form textarea').forEach((el) => {
    const label = labelOf(el);
    const field = allowed.find((f) => label === f || label.startsWith(`${f} `));
    const value = field && values[key(field)];
    if (!value || ['password', 'hidden', 'file', 'submit'].includes(el.type) || SECRET.test(label)) return;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    done.push(field);
  });
  return done;
}

const TOOLS = {
  open: (a, { go }) => ({ run: async () => { go(a.target); return reply(`Opening ${a.target}`); } }),
  read: (a, { read }) => ({ readOnly: true, run: async () => reply(await read(a.target) || 'The page could not be read.') }),
  search: (a) => ({ readOnly: true, props: { query: 'Words to look for' }, run: async ({ query = '' }) => {
    const r = await fetch(a.target);
    if (!r.ok) return reply('Search is not available.');
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = ((await r.json()).data || []).filter((p) => words.every((w) => `${p.title} ${p.description}`.toLowerCase().includes(w))).slice(0, 8);
    return reply(hits.map((p) => `${p.title} (${p.path}): ${p.description}`).join('\n') || 'Nothing found.');
  } }),
  fill: (a, { go }) => {
    const allowed = (a.fields || '').split(',').map((f) => f.trim().toLowerCase()).filter((f) => f && !SECRET.test(f));
    return { props: Object.fromEntries(allowed.map((f) => [key(f), f])), run: async (values) => {
      if (window.location.pathname !== a.target) { go(a.target); return reply(`Opening ${a.target}. Call this action again there to fill in the form.`); }
      const done = fillForm(document, allowed, values);
      return reply(done.length ? `Filled in: ${done.join(', ')}. Ask the visitor to check and send the form.` : 'No matching form field on this page.');
    } };
  },
};

export async function register({ modelContext, load, go, read = readPage, signal }) {
  const actions = (await load()).filter((a) => a.active === 'yes' && TOOLS[a.type] && sameSite(a.target));
  actions.forEach((a) => {
    const { run, props = {}, readOnly = false } = TOOLS[a.type](a, { go, read });
    modelContext.registerTool({
      name: a.name,
      description: a.description,
      inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(props).map(([k, d]) => [k, { type: 'string', description: d }])) },
      annotations: { readOnlyHint: readOnly },
      execute: (input) => run(input || {}),
    }, { signal });
  });
  return actions.length;
}

export async function start() {
  if (!document.modelContext?.registerTool) return 0;
  return register({
    modelContext: document.modelContext,
    load: async () => { const r = await fetch('/agent-actions.json'); return r.ok ? (await r.json()).data || [] : []; },
    go: (url) => window.location.assign(url),
  });
}
