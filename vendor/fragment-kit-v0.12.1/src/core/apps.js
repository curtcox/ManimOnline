// App capability manifests (`256t-app.json`) and registries, version 1 (spec/256t-app.md, PRINCIPLES.md §7.9).
// Data only: a manifest never causes code to be downloaded or run, and carries no credentials or engine URLs.
// Nothing here fetches unless asked to with a base URL the user chose (T1).
import { bytes, text, readResponse } from './bytes.js';
import { loadContent } from './content.js';
import { SLUG, VERB, checkFields, deepFreeze, isExactOrigin, isObject, isPlainText, nestsDeeper } from './validate.js';
import { KIB, MAX_URL_CHARS, MIB } from './limits.js';

export const APP_LIMITS = Object.freeze({ manifestBytes: 64 * KIB, registryBytes: MIB, registryApps: 500, depth: 16 });
const MEDIA = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;
const OPERATIONS = ['inspect', 'import', 'embed', 'run', 'export'];
const OPENS = ['v1', 'cid', 'legacy'];

/** A manifest or registry that cannot be used. `code` names the first rule broken, as in the spec vectors. */
export class AppManifestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AppManifestError';
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new AppManifestError(code, message);
};
function exactKeys(value, required, optional, code) {
  checkFields(value, { allowed: [...required, ...optional], required }, code, message => fail(code, `${message}.`));
}
const checkAppOrigin = (value, code = 'origin') => {
  if (!isExactOrigin(value)) fail(code, 'An app origin must be an exact HTTPS origin.');
};
function checkUrl(value, code) {
  if (typeof value !== 'string' || value.length > MAX_URL_CHARS) fail(code, 'URL missing or too long.');
  let url;
  try {
    url = new URL(value);
  } catch { fail(code, 'Invalid URL.'); }
  checkAppOrigin(url.origin, code);
  if (url.username || url.password || value.includes('#') || url.href !== value) fail(code, 'A link must be a normalized URL without credentials or fragment.');
}
function checkPath(value, code = 'path') {
  if (typeof value !== 'string' || value.length > 256 || !/^\/(?:[A-Za-z0-9._~-]+\/)*$/.test(value) || /\/\.\.?\//.test(value))
    fail(code, 'path must start and end with "/" and have no . or .. segments.');
}
function list(value, code, max, check) {
  if (!Array.isArray(value) || value.length > max) fail(code, 'Expected a bounded list.');
  value.forEach(check);
  const keys = value.map(item => JSON.stringify(item));
  if (new Set(keys).size !== keys.length) fail(code, 'Duplicate entries.');
}
const checkMaxBytes = (value, code) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1024 * MIB) fail(code, 'maxBytes must be 1 byte to 1 GiB.');
};

/** Check a `256t-app` manifest object: exactly the spec's fields, no more. Returns it. */
export function checkAppManifest(manifest) {
  if (nestsDeeper(manifest, APP_LIMITS.depth)) fail('depth', 'JSON nests too deeply.');
  exactKeys(manifest, ['format', 'version', 'name', 'origin', 'path', 'opens', 'operations'],
    ['description', 'documents', 'accepts', 'exports', 'callbacks', 'embed', 'links'], 'manifest');
  if (manifest.format !== '256t-app') fail('format', 'format must be "256t-app".');
  if (manifest.version !== 1) fail('version', 'Unsupported manifest version.');
  if (!isPlainText(manifest.name, 1, 100)) fail('name', 'name must be 1-100 plain characters.');
  if (Object.hasOwn(manifest, 'description') && !isPlainText(manifest.description, 1, 1000))
    fail('description', 'description must be 1-1000 plain characters.');
  checkAppOrigin(manifest.origin);
  checkPath(manifest.path);
  list(manifest.opens, 'opens', OPENS.length, item => {
    if (!OPENS.includes(item)) fail('opens', `Unknown form: ${item}`);
  });
  list(manifest.operations, 'operations', OPERATIONS.length, item => {
    if (!OPERATIONS.includes(item)) fail('operations', `Unknown operation: ${item}`);
  });
  if (Object.hasOwn(manifest, 'documents')) list(manifest.documents, 'documents', 32, item => {
    exactKeys(item, ['type', 'versions', 'maxBytes'], [], 'documents');
    if (typeof item.type !== 'string' || !SLUG.test(item.type)) fail('documents', 'Invalid document type.');
    list(item.versions, 'documents', 32, v => {
      if (!Number.isSafeInteger(v) || v < 1) fail('documents', 'Invalid version.');
    });
    if (!item.versions.length) fail('documents', 'versions must not be empty.');
    checkMaxBytes(item.maxBytes, 'documents');
  });
  for (const key of ['accepts', 'exports']) if (Object.hasOwn(manifest, key)) list(manifest[key], key, 32, item => {
    exactKeys(item, ['media'], ['maxBytes', 'name'], key);
    if (typeof item.media !== 'string' || !MEDIA.test(item.media)) fail(key, 'Invalid media type.');
    if (Object.hasOwn(item, 'maxBytes')) checkMaxBytes(item.maxBytes, key);
    if (Object.hasOwn(item, 'name') && (typeof item.name !== 'string' || !VERB.test(item.name))) fail(key, 'Invalid name.');
  });
  if (Object.hasOwn(manifest, 'callbacks')) {
    list(manifest.callbacks, 'callbacks', 32, item => {
      exactKeys(item, ['verb', 'returns'], ['input'], 'callbacks');
      if (typeof item.verb !== 'string' || !VERB.test(item.verb)) fail('callbacks', 'Invalid verb.');
      for (const key of ['returns', 'input']) if (Object.hasOwn(item, key)) list(item[key], 'callbacks', 16, m => {
        if (typeof m !== 'string' || !MEDIA.test(m)) fail('callbacks', 'Invalid media type.');
      });
    });
    if (new Set(manifest.callbacks.map(c => c.verb)).size !== manifest.callbacks.length) fail('callbacks', 'Duplicate verb.');
  }
  if (Object.hasOwn(manifest, 'embed')) {
    exactKeys(manifest.embed, ['path', 'protocol'], [], 'embed');
    checkPath(manifest.embed.path, 'embed');
    if (!manifest.embed.path.startsWith(manifest.path)) fail('embed', 'embed.path must be inside path.');
    if (manifest.embed.protocol !== 1) fail('embed', 'Unsupported embed protocol.');
  }
  if (manifest.operations.includes('embed') !== Object.hasOwn(manifest, 'embed')) fail('embed', 'The embed operation and the embed field go together.');
  if (Object.hasOwn(manifest, 'links')) {
    exactKeys(manifest.links, [], ['docs', 'gallery', 'source', 'issues'], 'links');
    for (const value of Object.values(manifest.links)) checkUrl(value, 'links');
  }
  return manifest;
}
/** An app's base URL (`origin + path`) as an exact string, or a thrown `base` error. */
export function appBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch { fail('base', 'Enter the app\'s address.'); }
  checkAppOrigin(url.origin, 'base');
  if (url.username || url.password || url.search || url.hash) fail('base', 'An app address has no sign-in, query or fragment.');
  checkPath(url.pathname, 'base');
  return url.origin + url.pathname;
}
/** Where a manifest is served: the app's base URL + ".well-known/256t-app.json". */
export const appManifestUrl = ({ origin, path }) => origin + path + '.well-known/256t-app.json';
function json(data, max, code) {
  const raw = typeof data === 'string' ? bytes(data) : data;
  if (!(raw instanceof Uint8Array)) fail('encoding', 'Expected JSON bytes or text.');
  if (raw.length > max) fail('size', `${code} is too large.`);
  try {
    return JSON.parse(text(raw));
  } catch { fail('encoding', `${code} is not UTF-8 JSON.`); }
}
/** Parse manifest bytes (at most 64 KiB, checked before parsing). With `fetchedFrom`, it must describe that URL (T2). */
export function parseAppManifest(data, fetchedFrom) {
  const manifest = checkAppManifest(json(data, APP_LIMITS.manifestBytes, 'The manifest'));
  if (fetchedFrom != null && appManifestUrl(manifest) !== fetchedFrom) fail('location', 'The manifest does not describe the address it was fetched from.');
  return manifest;
}
/** Check a `256t-registry` object: at most 500 valid manifests, one per base URL, at most 1 MiB. Returns it. */
export function checkAppRegistry(registry) {
  exactKeys(registry, ['format', 'version', 'apps'], ['name'], 'registry');
  if (registry.format !== '256t-registry') fail('format', 'format must be "256t-registry".');
  if (registry.version !== 1) fail('version', 'Unsupported registry version.');
  if (Object.hasOwn(registry, 'name') && !isPlainText(registry.name, 1, 100)) fail('registry', 'Invalid registry name.');
  if (!Array.isArray(registry.apps) || registry.apps.length > APP_LIMITS.registryApps) fail('registry', 'apps must be a list of at most 500.');
  const seen = new Set();
  for (const entry of registry.apps) {
    checkAppManifest(entry);
    const key = entry.origin + entry.path;
    if (seen.has(key)) fail('registry', `Duplicate app: ${key}`);
    seen.add(key);
  }
  if (bytes(JSON.stringify(registry)).length > APP_LIMITS.registryBytes) fail('size', 'The registry is too large.');
  return registry;
}
export const parseAppRegistry = data => checkAppRegistry(json(data, APP_LIMITS.registryBytes, 'The registry'));

/** The registry Fragment Kit ships. It is empty until apps serve manifests; deployments configure their own. */
export const KIT_APP_REGISTRY = Object.freeze({ format: '256t-registry', version: 1, name: 'Fragment Kit', apps: Object.freeze([]) });

/** `apps: { registry }` app config: a registry object, checked and frozen. Undefined means the kit's registry. */
export function validateAppsConfig(apps) {
  if (apps === undefined) return Object.freeze({ registry: KIT_APP_REGISTRY });
  if (!isObject(apps) || Object.keys(apps).some(key => key !== 'registry')) throw new Error('Invalid apps configuration field.');
  if (apps.registry === undefined) return Object.freeze({ registry: KIT_APP_REGISTRY });
  return Object.freeze({ registry: deepFreeze(checkAppRegistry(structuredClone(apps.registry))) });
}

/**
 * Fetch the manifest of an app whose address the user typed or picked (T1: never one taken from a document or
 * link). No redirects, no credentials, 64 KiB at most, and it must describe the address (T2).
 */
export async function fetchAppManifest(base, { fetchSource = globalThis.fetch, signal } = {}) {
  const app = new URL(appBaseUrl(base)), url = appManifestUrl({ origin: app.origin, path: app.pathname });
  let response;
  try {
    response = await fetchSource(url, { redirect: 'error', credentials: 'omit', cache: 'no-cache', signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    fail('fetch', `Could not reach ${new URL(url).host}.`);
  }
  if (!response.ok) fail('fetch', `${new URL(url).host} serves no app manifest (${response.status}).`);
  if (response.url && response.url !== url) fail('location', 'The manifest was served from another address.');
  let data;
  try {
    data = await readResponse(response, APP_LIMITS.manifestBytes);
  } catch { fail('size', 'The manifest is too large.'); }
  return parseAppManifest(data, url);
}
/** Load a registry published as 256t content and pinned by CID (verified, at most 1 MiB). Pass `contentOptions(config)`. */
export async function loadAppRegistry(cid, options = {}) {
  return parseAppRegistry(await loadContent(cid, { ...options, maxBytes: APP_LIMITS.registryBytes }));
}

/**
 * The apps a chooser can offer, from the configured registry (`config.apps.registry`, or `registry`). `find`
 * filters by what the content needs; `check` fetches a user-chosen app's manifest and reports whether it differs
 * from the registry's copy; the registry's copy stays in use until `accept` (T3) or a registry update.
 */
export function createAppRegistry({ config, registry, fetchSource = globalThis.fetch } = {}) {
  const source = registry === undefined ? (config?.apps?.registry ?? KIT_APP_REGISTRY) : checkAppRegistry(structuredClone(registry));
  const apps = new Map(source.apps.map(app => [app.origin + app.path, app]));
  const key = base => {
    const url = new URL(appBaseUrl(base));
    return url.origin + url.pathname;
  };
  return Object.freeze({
    name: source.name ?? null,
    list() { return [...apps.values()].map(app => structuredClone(app)); },
    get(base) {
      const app = apps.get(key(base));
      return app ? structuredClone(app) : null;
    },
    /** Apps that can take this: any of `type` (a document type and version), `media`, `operation`, `verb`. */
    find({ type, version, media, bytes: size, operation, verb } = {}) {
      return [...apps.values()].filter(app =>
        (!type || app.documents?.some(d => d.type === type && (version == null || d.versions.includes(version)) && (size == null || size <= d.maxBytes)))
        && (!media || app.accepts?.some(a => a.media === media && (size == null || a.maxBytes == null || size <= a.maxBytes)))
        && (!operation || app.operations.includes(operation))
        && (!verb || app.callbacks?.some(c => c.verb === verb))).map(app => structuredClone(app));
    },
    async check(base, options = {}) {
      const fetched = await fetchAppManifest(key(base), { fetchSource, ...options });
      const listed = apps.get(fetched.origin + fetched.path) ?? null;
      return { fetched, listed: listed && structuredClone(listed), changed: !listed || JSON.stringify(listed) !== JSON.stringify(fetched) };
    },
    /** Use a fetched manifest the user has seen and accepted, in place of the registry's copy, for this session. */
    accept(manifest) {
      const value = deepFreeze(checkAppManifest(structuredClone(manifest)));
      apps.set(value.origin + value.path, value);
      return structuredClone(value);
    },
  });
}
