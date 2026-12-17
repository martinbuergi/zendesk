import {
  toItem, pool, joinPath, parentPath, basename, isAsset, metaDocPath, metaDocsOf, tagsDocPath,
  toStructuredHtml, fromStructuredHtml, toSchemaHtml, normalizeMeta, hasMeta, parseTags,
  ASSET_SCHEMA, TAGS_SCHEMA, SCHEMAS, SCHEMA_FOLDER,
} from './utils.js';

export const DA_ADMIN = 'https://admin.da.live';
export const AEM_ADMIN = 'https://admin.hlx.page';
export const ROOT = '/assets';
const USAGE_FOLDER = '/.da/media-insights';
const CONCURRENCY = 6;

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function ensureOk(resp, what) {
  if (resp.ok) { return resp; }
  const reason = resp.headers?.get?.('x-error') || resp.statusText || '';
  const hint = resp.status === 401 || resp.status === 403 ? ' (check your permissions)' : '';
  throw new ApiError(`${what} failed: ${resp.status} ${reason}${hint}`.trim(), resp.status);
}

const form = (fields) => {
  const body = new FormData();
  Object.entries(fields).forEach(([key, value]) => body.append(key, value));
  return body;
};

const toSitePath = (value, org, repo) => {
  if (!value) { return null; }
  try {
    const { pathname } = new URL(value, 'https://x');
    const prefix = `/${org}/${repo}`;
    return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname;
  } catch {
    return null;
  }
};

// The index stores one path as a string, several as a JSON array string.
function parseOriginalPaths(value) {
  if (!value) { return []; }
  if (String(value).startsWith('[')) {
    try {
      return JSON.parse(value);
    } catch {
      return [];
    }
  }
  return [value];
}

// Map<assetPath, Set<pagePath>> keyed by every path an asset is known by.
export function buildUsageMap(rows, org, repo) {
  const usage = new Map();
  rows.forEach((row) => {
    if (!row.doc) { return; }
    const keys = [row.url, ...parseOriginalPaths(row.originalPath)]
      .map((v) => toSitePath(v?.trim(), org, repo))
      .filter(Boolean);
    keys.forEach((key) => {
      if (!usage.has(key)) { usage.set(key, new Set()); }
      usage.get(key).add(row.doc);
    });
  });
  return usage;
}

/**
 * @param {object} opts
 * @param {string} opts.org
 * @param {string} opts.repo
 * @param {(url: string, opts?: RequestInit) => Promise<Response>} opts.daFetch
 *   Authenticated fetch from the DA SDK (adds the IMS token for DA and AEM admin).
 */
export function createApi({
  org, repo, daFetch, root = ROOT, ref = 'main',
}) {
  const site = `/${org}/${repo}`;
  const src = (path) => `${DA_ADMIN}/source${site}${path}`;
  const aem = (route, path) => `${AEM_ADMIN}/${route}${site}/${ref}${path}`;

  const createFolder = async (path) => ensureOk(await daFetch(src(path), { method: 'POST' }), `Creating ${path}`);

  const saveText = async (path, text, type, what) => {
    const body = form({ data: new Blob([text], { type }) });
    return ensureOk(await daFetch(src(path), { method: 'POST', body }), what);
  };

  // `hidden` also returns dot-files and the metadata documents that belong to assets.
  async function list(path, { hidden = false } = {}) {
    const suffix = path === '/' ? '' : path;
    const resp = await daFetch(`${DA_ADMIN}/list${site}${suffix}`);
    if (resp.status === 404) { return []; }
    await ensureOk(resp, `Listing ${path}`);
    const items = (await resp.json()).map((raw) => toItem(raw, org, repo));
    if (hidden) { return items; }
    const metaDocs = metaDocsOf(items, root);
    return items.filter((i) => !basename(i.path).startsWith('.') && !metaDocs.has(i.path));
  }

  // The DAM folder and the structured content schemas, created on first use.
  async function ensureSetup() {
    if (root !== '/') {
      const siblings = await list(parentPath(root), { hidden: true });
      if (!siblings.some((i) => i.path === root && i.type === 'folder')) { await createFolder(root); }
    }
    const existing = new Set((await list(SCHEMA_FOLDER, { hidden: true })).map((i) => i.name));
    await Promise.all(Object.entries(SCHEMAS)
      .filter(([name]) => !existing.has(`${name}.html`))
      .map(([name, schema]) => saveText(joinPath(SCHEMA_FOLDER, `${name}.html`), toSchemaHtml(schema), 'text/html', `Creating schema ${name}`)));
  }

  /**
   * Breadth-first crawl with a concurrency cap. Stops early when `max` items are found.
   * `strict` (used before destructive operations) fails instead of returning a partial tree.
   */
  async function walk(start, {
    max = 10000, signal, onProgress, strict = false, hidden = false,
  } = {}) {
    const found = [];
    let queue = [start];
    while (queue.length && found.length < max && !signal?.aborted) {
      const results = await pool(queue, CONCURRENCY, (path) => list(path, { hidden }));
      const failed = results.find((r) => !r.ok);
      if (strict && failed) { throw failed.error; }
      const next = [];
      results.filter((r) => r.ok).forEach(({ value }) => {
        value.forEach((item) => {
          if (found.length >= max) { return; }
          found.push(item);
          if (item.type === 'folder') { next.push(item.path); }
        });
      });
      queue = next;
      onProgress?.(found.length);
    }
    if (strict && (queue.length || signal?.aborted)) {
      throw new ApiError(`${start} is too large to process in one go`);
    }
    return found;
  }

  async function readDoc(path) {
    const resp = await daFetch(src(path));
    if (resp.status === 404) { return null; }
    await ensureOk(resp, `Reading ${path}`);
    return fromStructuredHtml(await resp.text());
  }

  const removeIfThere = async (path) => {
    const resp = await daFetch(src(path), { method: 'DELETE' });
    if (resp.status !== 404) { await ensureOk(resp, `Deleting ${path}`); }
  };

  // Metadata of one asset, or null when it has none.
  async function readMeta(assetPath) {
    const doc = await readDoc(metaDocPath(assetPath));
    return doc?.schemaName === ASSET_SCHEMA ? normalizeMeta(doc.data) : null;
  }

  async function writeMeta(assetPath, meta) {
    const clean = normalizeMeta(meta);
    if (!hasMeta(clean)) { return removeIfThere(metaDocPath(assetPath)); }
    const html = toStructuredHtml(ASSET_SCHEMA, { path: assetPath, ...clean });
    return saveText(metaDocPath(assetPath), html, 'text/html', `Saving metadata of ${assetPath}`);
  }

  const removeMeta = (assetPath) => removeIfThere(metaDocPath(assetPath));

  // Rewritten rather than copied, so the document names the asset at its new path.
  async function transferMeta(from, to, verb) {
    const meta = await readMeta(from);
    if (!meta) { return; }
    await writeMeta(to, meta);
    if (verb === 'move') { await removeMeta(from); }
  }

  async function upload(path, file) {
    const resp = await daFetch(src(path), { method: 'POST', body: form({ data: file }) });
    return ensureOk(resp, `Uploading ${path}`);
  }

  async function remove(item) {
    await ensureOk(await daFetch(src(item.path), { method: 'DELETE' }), `Deleting ${item.path}`);
    if (isAsset(item)) { await removeMeta(item.path); }
  }

  async function getBlob(path) {
    const resp = await ensureOk(await daFetch(src(path)), `Downloading ${path}`);
    return resp.blob();
  }

  const transfer = (verb) => async (from, to) => {
    const resp = await daFetch(`${DA_ADMIN}/${verb}${site}${from}`, {
      method: 'POST',
      body: form({ destination: `${site}${to}` }),
    });
    return ensureOk(resp, `${verb === 'move' ? 'Moving' : 'Copying'} ${from}`);
  };
  const copyFile = transfer('copy');
  const moveFile = transfer('move');

  // DA copy/move do not carry folder contents, so folders are handled file by file.
  // Each asset brings its metadata document along.
  async function copy(item, to, { onProgress } = {}) {
    if (item.type !== 'folder') {
      await copyFile(item.path, to);
      return isAsset(item) ? transferMeta(item.path, to, 'copy') : undefined;
    }
    const tree = await walk(item.path, { strict: true, hidden: true, max: Infinity });
    await createFolder(to);
    const rebase = (path) => `${to}${path.slice(item.path.length)}`;
    for (const folder of tree.filter((i) => i.type === 'folder')) { await createFolder(rebase(folder.path)); }
    const metaDocs = new Set(tree.filter(isAsset).map((i) => metaDocPath(i.path)));
    const files = tree.filter((i) => i.type !== 'folder' && !metaDocs.has(i.path));
    let done = 0;
    const results = await pool(files, CONCURRENCY, async (file) => {
      await copyFile(file.path, rebase(file.path));
      if (isAsset(file)) { await transferMeta(file.path, rebase(file.path), 'copy'); }
      done += 1;
      onProgress?.(done, files.length);
    });
    const failed = results.filter((r) => !r.ok);
    if (failed.length) { throw new ApiError(`${failed.length} of ${files.length} files could not be copied`); }
    return undefined;
  }

  // The source folder is only deleted after every file in it, hidden ones included, was copied.
  async function move(item, to, { onProgress } = {}) {
    if (item.type !== 'folder') {
      await moveFile(item.path, to);
      return isAsset(item) ? transferMeta(item.path, to, 'move') : undefined;
    }
    await copy(item, to, { onProgress });
    return remove(item);
  }

  async function loadTags() {
    const doc = await readDoc(tagsDocPath(root));
    return doc?.schemaName === TAGS_SCHEMA ? parseTags(doc.data.tags).sort() : [];
  }

  async function saveTags(tags) {
    const sorted = parseTags(tags).sort((a, b) => a.localeCompare(b));
    await saveText(tagsDocPath(root), toStructuredHtml(TAGS_SCHEMA, { tags: sorted }), 'text/html', 'Saving tags');
    return sorted;
  }

  async function status(path) {
    const resp = await ensureOk(await daFetch(aem('status', path)), `Status of ${path}`);
    const json = await resp.json();
    return {
      preview: { status: json.preview?.status, lastModified: json.preview?.lastModified },
      live: { status: json.live?.status, lastModified: json.live?.lastModified },
    };
  }

  const aemAction = (route, method, label) => async (path) => {
    const resp = await daFetch(aem(route, path), { method });
    return ensureOk(resp, `${label} ${path}`);
  };
  const preview = aemAction('preview', 'POST', 'Previewing');
  const publish = aemAction('live', 'POST', 'Publishing');
  const unpublish = aemAction('live', 'DELETE', 'Unpublishing');

  // Usage comes from the index the da.live Media Library maintains. Best effort:
  // without that index the DAM still works, it just cannot show references.
  async function loadUsage() {
    const read = async (name) => {
      const resp = await daFetch(src(`${USAGE_FOLDER}/${name}`));
      return resp.ok ? resp.json() : null;
    };
    const meta = await read('index-meta.json');
    const chunked = meta?.chunked ?? meta?.data?.[0]?.chunked;
    const count = Number(meta?.chunkCount ?? meta?.data?.[0]?.chunkCount) || 0;
    const names = chunked && String(chunked) === 'true' && count
      ? Array.from({ length: count }, (_, i) => `index-${String(i).padStart(3, '0')}.json`)
      : ['index.json'];
    const sheets = await pool(names, CONCURRENCY, read);
    const rows = sheets.flatMap((r) => (r.ok && r.value ? r.value.media?.data || [] : []));
    return buildUsageMap(rows, org, repo);
  }

  return {
    org,
    repo,
    root,
    ensureSetup,
    list,
    walk,
    createFolder,
    upload,
    remove,
    getBlob,
    copy,
    move,
    readMeta,
    writeMeta,
    loadTags,
    saveTags,
    status,
    preview,
    publish,
    unpublish,
    loadUsage,
  };
}
