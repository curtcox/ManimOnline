import { decode64, readResponse } from './bytes.js';
import { cidLength, isCID, verify } from './cid.js';
import { selfHostedSource } from './self-hosted.js';

const OPTIONS = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'follow' };

/**
 * Fetch verified data, independent of a document adapter. With `selfHosted` (app config or a
 * source), a listed CID is read from the app's own copy first; a missing, unreachable or
 * mismatched copy falls back to `url`, by default `<contentBase><cid>` (contentBase defaults to
 * https://256t.us/; pass the app's `config.hashbin.contentBase`).
 */
export async function loadContent(cid,
  { maxBytes, fetchSource = globalThis.fetch, contentBase = 'https://256t.us/', url = `${contentBase}${cid}`, signal, headers, selfHosted } = {}) {
  if (!isCID(cid)) throw new Error('Invalid CID.');
  const length = cidLength(cid);
  if (!Number.isSafeInteger(maxBytes) || length > maxBytes) throw new Error('Saved source exceeds the byte limit.');
  if (length <= 64) {
    const content = decode64(cid.slice(8), 64);
    await verify(cid, content);
    return content;
  }
  const local = selfHostedSource(selfHosted, { fetchSource });
  if (local && await local.has(cid)) {
    try {
      const response = await fetchSource(local.url(cid), { signal, ...OPTIONS, credentials: 'same-origin' });
      if (response.ok) {
        const content = await readResponse(response, length);
        await verify(cid, content);
        return content;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      // Fall back to the content host.
    }
  }
  const response = await fetchSource(url, { signal, headers, ...OPTIONS });
  if (!response.ok)
    throw new Error(response.status === 404
      ? 'Saved source was not found. It may have expired or been deleted.'
      : `HashBin load failed (HTTP ${response.status}).`);
  const content = await readResponse(response, length);
  await verify(cid, content);
  return content;
}

/**
 * Where an app's verified content comes from, as `loadContent` and CID-link parsers take it: the configured
 * allowed hosts, 256t content base and self-hosted copies. Fields the config lacks are left out, so callers
 * keep their own defaults.
 */
export function contentOptions(config) {
  const out = {};
  if (config?.allowedHosts) out.allowedHosts = config.allowedHosts;
  if (config?.hashbin?.contentBase) out.contentBase = config.hashbin.contentBase;
  if (config?.selfHosted) out.selfHosted = config.selfHosted;
  return out;
}
