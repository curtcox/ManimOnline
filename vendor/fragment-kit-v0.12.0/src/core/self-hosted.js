import { readResponse, text } from './bytes.js';
import { isCID } from './cid.js';
import { MIB } from './limits.js';

/**
 * Self-hosted 256t content, the same format as HashBin SDK v0.7.0: an app serves copies of CIDs
 * it needs (gallery examples) as `<dir>/<cid>` and lists them in `<dir>/index.json`. Loads try a
 * listed copy first and fall back to 256t.us; every copy is still verified against its CID.
 */
export const SELF_HOSTED_FORMAT = '256t-self-hosted/v1';
export const SELF_HOSTED_MAX_MANIFEST_BYTES = MIB;

/** The CIDs in a manifest (`{format, cids}` or a bare array). Throws on anything else. */
export function parseSelfHostedManifest(value) {
  const cids = Array.isArray(value) ? value : value?.format === SELF_HOSTED_FORMAT ? value.cids : null;
  if (!Array.isArray(cids) || !cids.every(isCID)) throw new Error(`Self-hosted manifest must be ${SELF_HOSTED_FORMAT} with a cids array of 256t CIDs.`);
  return new Set(cids);
}

/** Validates the `selfHosted` app config: `{manifestUrl}` (files beside it unless `baseUrl`) or `{baseUrl, cids}`. */
export function validateSelfHostedConfig(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['manifestUrl', 'baseUrl', 'cids'].includes(key)))
    throw new Error('Invalid selfHosted configuration field.');
  for (const key of ['manifestUrl', 'baseUrl'])
    if (value[key] !== undefined && (typeof value[key] !== 'string' || !value[key].trim())) throw new Error(`selfHosted ${key} must be a URL.`);
  if (value.cids !== undefined) parseSelfHostedManifest(value.cids);
  if (!value.manifestUrl && !value.cids) throw new Error('selfHosted needs manifestUrl or cids.');
  return Object.freeze({ ...value, ...(value.cids ? { cids: Object.freeze([...value.cids]) } : {}) });
}

const sources = new Map();

/**
 * A shared source for a config, resolved against the page: `{baseUrl, url(cid), has(cid)}`.
 * An unreadable manifest lists nothing for this call and is fetched again next time. Relative
 * URLs with no page to resolve against (Node, tests) give null: loads use 256t.us.
 */
export function selfHostedSource(option, { fetchSource = (...args) => globalThis.fetch(...args), base = globalThis.location?.href } = {}) {
  if (!option) return null;
  if (typeof option.has === 'function') return option;
  const config = validateSelfHostedConfig(option);
  const http = url => {
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('selfHosted URLs must be HTTP(S).');
    return url;
  };
  const resolve = (value, against) => {
    try {
      return new URL(value, against);
    } catch { return null; }
  };
  const manifest = config.manifestUrl ? resolve(config.manifestUrl, base) : null;
  if (config.manifestUrl && !manifest) return null;
  if (manifest) http(manifest);
  const dir = resolve(config.baseUrl ?? './', manifest ?? base);
  if (!dir) return null;
  http(dir);
  const baseUrl = dir.href.replace(/\/?$/, '/'), key = JSON.stringify([manifest?.href, baseUrl, config.cids]);
  if (sources.has(key)) return sources.get(key);
  let listed = config.cids ? Promise.resolve(parseSelfHostedManifest(config.cids)) : null;
  async function load() {
    const response = await fetchSource(manifest.href, { credentials: 'same-origin', cache: 'no-cache' });
    if (!response.ok) throw new Error(`Self-hosted manifest failed (HTTP ${response.status}).`);
    return parseSelfHostedManifest(JSON.parse(text(await readResponse(response, SELF_HOSTED_MAX_MANIFEST_BYTES))));
  }
  const source = Object.freeze({
    baseUrl, url: cid => baseUrl + cid,
    async has(cid) {
      listed ||= load().catch(() => {
        listed = null;
        return new Set();
      });
      return (await listed).has(cid);
    },
  });
  sources.set(key, source);
  return source;
}
