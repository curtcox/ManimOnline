import { ServiceError } from './errors.js';
import { costOf } from './transport.js';

const SERVICE = 'notjustme';
export const NOTJUSTME_ORIGIN = 'https://notjustme.us';
export const SECRET_ID = /^sec_[0-9a-f]{20}$/;
export const REQUEST_DIGEST = /^[A-Za-z0-9_-]{43}$/;
/** The vault's request states (not-just-me spec/requests.md §1). */
export const REQUEST_STATES = Object.freeze(['open', 'ready', 'released', 'rehearsed', 'cancelled', 'vetoed', 'denied', 'expired']);
const FINAL = ['released', 'rehearsed', 'cancelled', 'vetoed', 'denied', 'expired'];
const KINDS = ['reveal', 'drill', 'change', 'rotate', 'destroy', 'decrypt', 'sign'];
const POLL = 60 * 1000;
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const bad = what => { throw new ServiceError('invalid', `Invalid ${what}.`, { service: SERVICE }); };
const text = (value, max) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, max) : '';
const seconds = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function secret(id) { if (typeof id !== 'string' || !SECRET_ID.test(id)) bad('secret id'); return id; }
function digest(value) { if (typeof value !== 'string' || !REQUEST_DIGEST.test(value)) bad('request digest'); return value; }
/** Plain text the vault shows approvers: 1–280 characters, no control or format characters. */
function purpose(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 280 || /[\p{Cc}\p{Cf}]/u.test(value)) bad('purpose (1–280 plain-text characters)');
  return value.trim();
}
/** What the app sees of a request. Vault text (purpose, what is missing) is bounded and rendered as text only. */
function requestView(value, secretId) {
  if (!plain(value)) return null;
  const request = plain(value.request) ? value.request : value;
  if (typeof value.digest !== 'string' || !REQUEST_DIGEST.test(value.digest) || !REQUEST_STATES.includes(value.state)) return null;
  const failures = Array.isArray(value.failures) ? value.failures.slice(0, 8).map(f => text(f?.message, 200)).filter(Boolean) : [];
  return Object.freeze({
    secret: secretId, digest: value.digest, state: value.state, final: FINAL.includes(value.state),
    kind: KINDS.includes(request.kind) ? request.kind : 'other', purpose: text(request.purpose, 500),
    matchingNumber: typeof value.matching_number === 'string' && /^\d{2}$/.test(value.matching_number) ? value.matching_number : null,
    openedAt: seconds(request.opened_at), expiresAt: seconds(value.expires_at), missing: text(failures.join('; '), 200),
  });
}

/**
 * notjustme.us through devicebasedauth.org: open a drill under a secret's procedure, follow any request on it, cancel
 * one, and hand off to notjustme.us to approve. Nothing is revealed to the app: a drill releases no share, and the
 * ephemeral key a request must carry is made here and its private half thrown away at once.
 */
export function createNotjustme({ transport, paid, frame, config, window = globalThis.window, document = globalThis.document }) {
  /** Only the configured secrets, and of those only the ones the approved grant still names (`secret:<id>`). */
  function allowed(id) {
    secret(id);
    if (!config.secrets.includes(id)) throw new ServiceError('not_granted', 'This app is not set up to use that secret.', { service: SERVICE });
    const resources = frame.resources('notjustme.us');
    if (resources && resources.length && !resources.includes(`secret:${id}`)) throw new ServiceError('not_granted', "This app's devicebasedauth.org approval does not include that secret. Connect again to ask for it.", { service: SERVICE });
    return id;
  }
  async function call(request) {
    try { const result = await transport.send({ service: SERVICE, ...request }); paid.record(costOf(result.headers, result.json)); return result.json ?? {}; }
    catch (error) { if (error instanceof ServiceError && error.cost) paid.record(error.cost); throw error; }
  }
  const path = (id, rest = '') => `/api/v1/secrets/${encodeURIComponent(allowed(id))}/requests${rest}`;
  async function ephemeralKey() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    return hex(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  }
  const checked = (value, id) => { const view = requestView(value, id); if (!view) throw new ServiceError('invalid_response', 'notjustme.us sent an invalid request.', { service: SERVICE }); return view; };
  const requests = Object.freeze({
    /**
     * Opens a drill: the procedure's people and witnesses check and sign, and nothing is released. The vault does not
     * charge yet, so it is not quoted; a cost a reply reports is recorded. Opening is not idempotent: call it once per click.
     */
    async open(id, { purpose: value, kind = 'drill' } = {}, { signal } = {}) {
      allowed(id);
      if (kind !== 'drill') bad('kind (only drills in this version)');
      const body = { kind, purpose: purpose(value), ephemeral_key: await ephemeralKey() };
      return checked(await call({ method: 'POST', path: path(id), body, signal }), id);
    },
    async get(id, value, { signal } = {}) { return checked(await call({ path: path(id, `/${digest(value)}`), signal }), id); },
    /** Every request on the secret this account can see, newest first; at most 100. */
    async list(id, { signal } = {}) {
      const json = await call({ path: path(id), signal });
      if (!Array.isArray(json.requests) || json.requests.length > 1000) throw new ServiceError('invalid_response', 'notjustme.us sent an invalid request list.', { service: SERVICE });
      return json.requests.slice(0, 100).map(entry => requestView(entry, id)).filter(Boolean);
    },
    async cancel(id, value, { signal } = {}) { return checked(await call({ method: 'POST', path: path(id, `/${digest(value)}/cancel`), signal }), id); },
    /**
     * Polls while the page is visible, at most once a minute, until a final state or `signal` aborts.
     * `onState(view)` gets each changed state. Resolves with the last view.
     */
    async watch(id, value, { signal, onState = () => {}, interval = POLL } = {}) {
      allowed(id); digest(value);
      if (!Number.isFinite(interval) || interval < 1000) bad('interval');
      let last = null;
      while (!signal?.aborted) {
        if (document?.visibilityState !== 'hidden') {
          const view = await requests.get(id, value, { signal });
          if (!last || last.state !== view.state || last.missing !== view.missing) { last = view; onState(view); }
          if (view.final) return view;
        }
        await new Promise(resolve => { const timer = setTimeout(resolve, interval); signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
      }
      return last;
    },
  });
  return Object.freeze({
    origin: NOTJUSTME_ORIGIN,
    requests,
    handoff: Object.freeze({
      /** From a click: opens the request on notjustme.us in a new tab, with nothing else in the URL. */
      approve(id, value) {
        const url = `${NOTJUSTME_ORIGIN}/app/#/s/${allowed(id)}/r/${digest(value)}`;
        window.open(url, '_blank', 'noopener,noreferrer');
        return url;
      },
    }),
  });
}
