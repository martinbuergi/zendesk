// Pure helpers: no DOM, no network. Everything here is unit tested.

export const TYPES = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'],
  svg: ['svg'],
  video: ['mp4'],
  pdf: ['pdf'],
  document: ['html', 'json'],
};

// https://www.aem.live/docs/limits
export const LIMITS = {
  image: 20 * 1024 * 1024,
  pdf: 20 * 1024 * 1024,
  video: 36 * 1024 * 1024,
  svg: 40 * 1024,
};

export const DELIVERABLE = ['jpg', 'jpeg', 'png', 'avif', 'webp', 'svg', 'mp4', 'pdf', 'json', 'html'];

export const METADATA_FIELDS = ['title', 'alt', 'description', 'tags'];

export function getType(ext) {
  const lower = ext?.toLowerCase();
  if (!lower) { return 'folder'; }
  return Object.keys(TYPES).find((type) => TYPES[type].includes(lower)) || 'other';
}

export const isAsset = (item) => item.type !== 'folder' && item.type !== 'document';

export function toItem(raw, org, repo) {
  const prefix = `/${org}/${repo}`;
  const path = raw.path.startsWith(prefix) ? raw.path.slice(prefix.length) || '/' : raw.path;
  const type = getType(raw.ext);
  return {
    path,
    name: raw.ext ? `${raw.name}.${raw.ext}` : raw.name,
    ext: raw.ext?.toLowerCase() || '',
    type,
    lastModified: raw.lastModified || 0,
  };
}

export function joinPath(...parts) {
  const joined = parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/');
  const path = joined.startsWith('/') ? joined : `/${joined}`;
  return path.length > 1 ? path.replace(/\/$/, '') : path;
}

export function parentPath(path) {
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '/' : path.slice(0, idx);
}

export function basename(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function splitName(name) {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) { return { stem: name, ext: '' }; }
  return { stem: name.slice(0, idx), ext: name.slice(idx + 1).toLowerCase() };
}

// Edge Delivery paths are lowercase a-z, 0-9 and hyphens.
export function sanitizeName(name, { keepExt = true } = {}) {
  const { stem, ext } = keepExt ? splitName(name) : { stem: name, ext: '' };
  const clean = stem
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
  return ext ? `${clean}.${ext}` : clean;
}

export function uniqueName(name, taken) {
  const set = taken instanceof Set ? taken : new Set(taken);
  if (!set.has(name)) { return name; }
  const { stem, ext } = splitName(name);
  let i = 1;
  let candidate;
  do {
    candidate = ext ? `${stem}-${i}.${ext}` : `${stem}-${i}`;
    i += 1;
  } while (set.has(candidate));
  return candidate;
}

export function formatBytes(bytes) {
  if (bytes === undefined || bytes === null) { return ''; }
  if (bytes < 1024) { return `${bytes} B`; }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function validateUpload(file) {
  const { ext } = splitName(file.name);
  const type = getType(ext);
  const limit = LIMITS[type];
  if (limit && file.size > limit) {
    return { ok: false, error: `${file.name} is ${formatBytes(file.size)}; the ${type} limit is ${formatBytes(limit)}` };
  }
  if (!DELIVERABLE.includes(ext)) {
    return { ok: true, warning: `.${ext || '?'} files are stored but not delivered by Edge Delivery Services` };
  }
  return { ok: true };
}

export function formatDate(ms) {
  if (!ms) { return ''; }
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function parseTags(value) {
  const list = Array.isArray(value) ? value : (value || '').split(',');
  return [...new Set(list.map((t) => String(t).trim()).filter(Boolean))];
}

export function getUrls(org, repo, path) {
  const host = `main--${repo}--${org}`;
  const folder = parentPath(path);
  return {
    source: `https://content.da.live/${org}/${repo}${path}`,
    preview: `https://${host}.aem.page${path}`,
    live: `https://${host}.aem.live${path}`,
    folder: `https://da.live/#/${org}/${repo}${folder === '/' ? '' : folder}`,
  };
}

// Edge Delivery generates these from the original on the Media Bus.
export function getRenditions(item, url) {
  if (item.type !== 'image') { return []; }
  const format = item.ext === 'jpg' ? 'jpeg' : item.ext;
  return [
    { label: 'Original', url },
    ...[750, 2000].flatMap((width) => [
      { label: `${width}px WebP`, url: `${url}?width=${width}&format=webply&optimize=medium` },
      { label: `${width}px ${item.ext.toUpperCase()}`, url: `${url}?width=${width}&format=${format}&optimize=medium` },
    ]),
  ];
}

// --- Metadata as DA structured content ---
// Each asset has one structured content document next to it: /a/beach.png -> /a/beach-png.html.
// The HTML is the DA structured content wire format (see adobe/da-sc-sdk), so the documents
// open in the da.live form editor and are delivered as JSON.

export const ASSET_SCHEMA = 'asset';
export const TAGS_SCHEMA = 'asset-tags';
export const TAGS_DOC = 'asset-tags';
export const SCHEMA_FOLDER = '/.da/forms/schemas';
const SHARED_METADATA = 'https://headless.adobe.net/schemas/shared/metadata/versions/1.0.0';

const documentSchema = (title, data) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title,
  type: 'object',
  properties: {
    metadata: { title: 'Metadata', $ref: SHARED_METADATA },
    data,
  },
  required: ['metadata', 'data'],
});

const tagList = { type: 'array', title: 'Tags', items: { type: 'string', title: 'Tag' } };

export const SCHEMAS = {
  [ASSET_SCHEMA]: documentSchema('Asset', {
    type: 'object',
    title: 'Asset metadata',
    required: ['path'],
    properties: {
      path: {
        type: 'string', title: 'Asset', description: 'The asset this metadata describes. Set by the Assets app.', readOnly: true,
      },
      title: { type: 'string', title: 'Title' },
      alt: { type: 'string', title: 'Alt text', description: 'Default alt text when the asset is inserted into a page.' },
      description: { type: 'string', title: 'Description', 'x-semantic-type': 'long-text' },
      tags: tagList,
    },
  }),
  [TAGS_SCHEMA]: documentSchema('Asset tags', {
    type: 'object',
    title: 'Tag list',
    properties: { tags: tagList },
  }),
};

export function metaDocPath(assetPath) {
  const { stem, ext } = splitName(basename(assetPath));
  return joinPath(parentPath(assetPath), `${stem}${ext ? `-${ext}` : ''}.html`);
}

export const tagsDocPath = (root) => joinPath(root, `${TAGS_DOC}.html`);

// The metadata documents of a folder listing, which the DAM shows as part of their asset.
export function metaDocsOf(items, root) {
  const docs = new Set(items.filter(isAsset).map((i) => metaDocPath(i.path)));
  docs.add(tagsDocPath(root));
  return docs;
}

const escapeText = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const isEmpty = (value) => (Array.isArray(value) ? !value.length : !String(value ?? '').trim());

const row = (key, cell) => `<div><div><h3>${key}</h3></div><div>${cell}</div></div>`;

// Empty values are left out, the way the SDK writes them.
export function toStructuredHtml(schemaName, data) {
  const rows = Object.entries(data)
    .filter(([, value]) => !isEmpty(value))
    .map(([key, value]) => row(key, Array.isArray(value)
      ? `<ul>${value.map((v) => `<li>${escapeText(v)}</li>`).join('')}</ul>`
      : `<p>${escapeText(value)}</p>`))
    .join('');
  const form = `<div class="da-form">${row('x-schema-name', `<p>${schemaName}</p>`)}</div>`;
  return `<body><header></header><main><div>${form}<div class="${schemaName}">${rows}</div></div></main><footer></footer></body>`;
}

const rowsOf = (block) => [...(block?.children || [])]
  .map((r) => [r.children[0]?.textContent.trim(), r.children[1]])
  .filter(([key, cell]) => key && cell);

// Reads the flat values of a structured content document. Null if it is not one.
export function fromStructuredHtml(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  const form = doc.querySelector('.da-form');
  const schemaName = rowsOf(form).find(([key]) => key === 'x-schema-name')?.[1].textContent.trim();
  if (!schemaName) { return null; }
  const block = [...form.parentElement.children]
    .find((el) => el !== form && el.classList.contains(schemaName));
  const data = {};
  rowsOf(block).forEach(([key, cell]) => {
    const list = cell.querySelector('ul, ol');
    data[key] = list
      ? [...list.querySelectorAll('li')].map((li) => li.textContent.trim()).filter(Boolean)
      : [...cell.querySelectorAll('p')].map((p) => p.textContent).join('\n') || cell.textContent;
  });
  return { schemaName, data };
}

export function toSchemaHtml(schema) {
  return `<body><header></header><main><div><pre><code>${escapeText(JSON.stringify(schema, null, 2))}</code></pre></div></main><footer></footer></body>`;
}

export function normalizeMeta(data = {}) {
  return {
    title: String(data.title || '').trim(),
    alt: String(data.alt || '').trim(),
    description: String(data.description || '').trim(),
    tags: parseTags(data.tags),
  };
}

export const hasMeta = (meta) => Boolean(meta) && METADATA_FIELDS.some((f) => !isEmpty(meta[f]));

// Drops cached metadata of a path and everything below it.
export function forgetMetadata(cache, root) {
  [...cache.keys()].forEach((path) => {
    if (path === root || path.startsWith(`${root}/`)) { cache.delete(path); }
  });
  return cache;
}

// --- Search & filters ---

// Free text plus qualifiers: type:image ext:png tag:hero is:untagged is:noalt
export function parseQuery(query) {
  const terms = [];
  const filters = {};
  (query || '').trim().split(/\s+/).filter(Boolean).forEach((token) => {
    const match = token.match(/^(type|tag|ext|is):(.+)$/i);
    if (!match) {
      terms.push(token.toLowerCase());
      return;
    }
    const key = match[1].toLowerCase();
    filters[key] = [...(filters[key] || []), match[2].toLowerCase()];
  });
  return { terms, filters };
}

export function matches(item, meta, { terms, filters }, { types = [], tags = [] } = {}) {
  const itemTags = (meta?.tags || []).map((t) => t.toLowerCase());
  const wantTypes = [...types, ...(filters.type || [])];
  const wantTags = [...tags.map((t) => t.toLowerCase()), ...(filters.tag || [])];
  if (wantTypes.length && !wantTypes.includes(item.type)) { return false; }
  if (filters.ext && !filters.ext.includes(item.ext)) { return false; }
  if (!wantTags.every((t) => itemTags.includes(t))) { return false; }
  if (filters.is?.includes('untagged') && itemTags.length) { return false; }
  if (filters.is?.includes('noalt') && (item.type !== 'image' || meta?.alt)) { return false; }
  if (!terms.length) { return true; }
  const haystack = [item.path, meta?.title, meta?.alt, meta?.description, ...itemTags]
    .filter(Boolean).join(' ').toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function sortItems(items, sort = 'name', meta = new Map()) {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const sorters = {
    name: byName,
    modified: (a, b) => b.lastModified - a.lastModified || byName(a, b),
    type: (a, b) => a.type.localeCompare(b.type) || byName(a, b),
    title: (a, b) => (meta.get(a.path)?.title || a.name)
      .localeCompare(meta.get(b.path)?.title || b.name, undefined, { numeric: true }),
  };
  const folders = items.filter((i) => i.type === 'folder').sort(byName);
  const files = items.filter((i) => i.type !== 'folder').sort(sorters[sort] || byName);
  return [...folders, ...files];
}

// Run async tasks with a concurrency cap; results keep input order and never throw.
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next;
      next += 1;
      try {
        results[idx] = { ok: true, value: await fn(items[idx], idx) };
      } catch (error) {
        results[idx] = { ok: false, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function escapeHtml(str) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(str ?? '').replace(/[&<>"']/g, (c) => map[c]);
}

// Images use content.da.live, which preview ingests without browser auth.
export function toInsertHtml(item, meta, urls) {
  if (item.type === 'image' || item.type === 'svg') {
    return `<img src="${escapeHtml(urls.source)}" alt="${escapeHtml(meta?.alt)}">`;
  }
  return `<a href="${escapeHtml(item.path)}">${escapeHtml(meta?.title || item.name)}</a>`;
}
