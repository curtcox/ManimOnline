// Return-URL callbacks, `#r1.` version 1 (spec/r1-callbacks.md, PRINCIPLES.md §7.8).
// App A asks app or service B to do something by opening B's URL with `return`, `state` and
// optional `verb` query parameters; B answers by navigating to `return` with `#r1.<base64url JSON>`.
// Nothing here navigates by itself, and a result is data only.
import { encode64, decode64, bytes, text } from './bytes.js';
import { createStorage } from './storage.js';
import { VERB, isExactOrigin, isObject, isPlainText, nestsDeeper } from './validate.js';
import { KIB, MAX_URL_CHARS } from './limits.js';

export const CALLBACK_LIMITS = Object.freeze({ returnUrl: MAX_URL_CHARS, encoded: 16 * KIB, json: 12 * KIB, depth: 16, message: 1000 });
const STATE = /^[A-Za-z0-9_-]{22,64}$/, ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const PARAMS = ['return', 'state', 'verb'];
const DEFAULT_TTL = 60 * 60 * 1000;

/** A callback that cannot be used. `code` names the first rule broken, as in spec/r1-callbacks.md §3. */
export class CallbackError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CallbackError';
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new CallbackError(code, message);
};

function checkCallbackOrigin(value, code) {
  if (!isExactOrigin(value)) fail(code, 'A callback origin must be an exact HTTPS origin.');
  return value;
}
function checkReturn(value) {
  if (typeof value !== 'string' || value.length > CALLBACK_LIMITS.returnUrl) fail('return', 'The return URL is missing or too long.');
  let url;
  try {
    url = new URL(value);
  } catch { fail('return', 'Invalid return URL.'); }
  checkCallbackOrigin(url.origin, 'return');
  if (url.username || url.password) fail('return', 'The return URL carries credentials.');
  if (value.includes('#')) fail('return', 'The return URL carries a fragment.');
  if (url.href !== value) fail('return', 'The return URL is not in normalized form.');
  return url;
}
function checkResult(result) {
  if (!isObject(result) || Object.keys(result).length !== 1) fail('result', 'A callback result has exactly one of ok, cancelled or error.');
  if (Object.hasOwn(result, 'cancelled')) {
    if (result.cancelled !== true) fail('result', 'cancelled must be true.');
    return;
  }
  if (Object.hasOwn(result, 'error')) {
    const error = result.error;
    if (!isObject(error) || Object.keys(error).length !== 2 || !ERROR_CODE.test(error.code) || !isPlainText(error.message, 0, CALLBACK_LIMITS.message))
      fail('result', 'Invalid callback error.');
    return;
  }
  if (!Object.hasOwn(result, 'ok')) fail('result', 'A callback result has exactly one of ok, cancelled or error.');
}
/** Check a decoded `#r1.` payload: exactly from, verb, state and result. Returns it. */
export function checkCallbackPayload(payload) {
  if (!isObject(payload)) fail('payload', 'A callback payload must be an object.');
  const keys = Object.keys(payload);
  if (keys.length !== 4 || !['from', 'verb', 'state', 'result'].every(key => keys.includes(key)))
    fail('payload', 'A callback payload has exactly from, verb, state and result.');
  checkCallbackOrigin(payload.from, 'from');
  if (typeof payload.verb !== 'string' || !VERB.test(payload.verb)) fail('verb', 'Invalid callback verb.');
  if (typeof payload.state !== 'string' || !STATE.test(payload.state)) fail('state', 'Invalid callback state.');
  if (nestsDeeper(payload, CALLBACK_LIMITS.depth)) fail('depth', 'The callback payload nests too deeply.');
  checkResult(payload.result);
  return payload;
}
/** The `#r1.` fragment for a payload. Throws `size` when it is too large: return a CID instead. */
export function buildCallbackFragment(payload) {
  checkCallbackPayload(payload);
  const json = bytes(JSON.stringify(payload));
  if (json.length > CALLBACK_LIMITS.json) fail('size', 'The callback result is too large; return a CID instead.');
  return '#r1.' + encode64(json);
}
/** Parse a fragment. Null when it is not `#r1.`; throws a CallbackError when it is one but invalid. */
export function parseCallbackFragment(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#r1.')) return null;
  const encoded = hash.slice(4);
  if (encoded.length > CALLBACK_LIMITS.encoded) fail('size', 'The callback payload is too large.');
  let json, payload;
  try {
    json = decode64(encoded, CALLBACK_LIMITS.json);
  } catch (error) { fail(/limit/.test(error.message) ? 'size' : 'encoding', 'The callback payload is not valid base64url.'); }
  try {
    payload = JSON.parse(text(json));
  } catch { fail('encoding', 'The callback payload is not UTF-8 JSON.'); }
  return checkCallbackPayload(payload);
}
/** B: the callback request in a URL, `{return, state, verb}` (verb may be null), or null if there is none. */
export function parseCallbackRequest(href) {
  const params = new URL(href).searchParams, [ret, state, verb] = PARAMS.map(key => params.getAll(key));
  if (!ret.length && !state.length && !verb.length) return null;
  if (ret.length !== 1 || state.length !== 1 || verb.length > 1) fail('request', 'A callback request needs exactly one return and one state.');
  checkReturn(ret[0]);
  if (!STATE.test(state[0])) fail('state', 'Invalid callback state.');
  if (verb.length && !VERB.test(verb[0])) fail('verb', 'Invalid callback verb.');
  return Object.freeze({ return: ret[0], state: state[0], verb: verb[0] ?? null, origin: new URL(ret[0]).origin });
}
/**
 * B: read the callback request and remove its parameters from the address bar before anything else (R1.3),
 * so they never reach links, drafts or reports. An invalid request is still removed, then thrown.
 */
export function takeCallbackRequest({ location = globalThis.location, history = globalThis.history } = {}) {
  const href = String(location.href), url = new URL(href);
  if (!PARAMS.some(key => url.searchParams.has(key))) return null;
  for (const key of PARAMS) url.searchParams.delete(key);
  history?.replaceState(history.state, '', url.href);
  return parseCallbackRequest(href);
}
/**
 * B: the URL to send a response to. Call it from a user action (R1.5). The return origin must be in
 * `allowedOrigins`, or `approved` after the user was shown `request.origin` (R1.4).
 */
export function callbackResponse(request, { from, result, verb = request?.verb, allowedOrigins = [], approved = false } = {}) {
  if (!request?.return) fail('request', 'There is no callback request to answer.');
  const target = checkReturn(request.return);
  if (!approved && !allowedOrigins.includes(target.origin)) fail('origin', `Not sending the result to ${target.host}: it is not an allowed origin.`);
  if (!verb) fail('verb', 'Name the operation performed.');
  return target.href + buildCallbackFragment({ from, verb, state: request.state, result });
}

function randomState(crypto) {
  const values = crypto.getRandomValues(new Uint8Array(16)); // 128 bits → 22 base64url characters
  return encode64(values);
}
/**
 * A: ask other apps for results and accept their answers. Pending requests are kept in the app's prefixed
 * session storage (per tab) for `ttl` milliseconds, one hour by default.
 */
export function createCallbacks({ config, storage, kind = 'sessionStorage', ttl = DEFAULT_TTL, now = () => Date.now(), crypto = globalThis.crypto } = {}) {
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > DEFAULT_TTL) throw new Error('A callback lifetime must be at most one hour.');
  const store = createStorage({ prefix: config?.storagePrefix, storage, kind });
  const key = state => `r1:${state}`;
  function pending(state) {
    try {
      const value = JSON.parse(store.getItem(key(state)));
      return isObject(value) ? value : null;
    } catch { return null; }
  }
  return Object.freeze({
    /**
     * Record a pending request (R1.1, R1.2) and return `{href, state}`: B's URL with `return`, `state` and
     * `verb` added. `returnUrl` (default: the current page without its fragment) carries any state A needs back.
     */
    request(target, { verb = null, returnUrl } = {}) {
      const url = new URL(target);
      checkCallbackOrigin(url.origin, 'origin');
      if (url.username || url.password) fail('origin', 'A callback target cannot carry credentials.');
      if (verb !== null && (typeof verb !== 'string' || !VERB.test(verb))) fail('verb', 'Invalid callback verb.');
      let back;
      try {
        back = new URL(returnUrl ?? globalThis.location?.href);
      } catch { fail('return', 'Give the URL to return to.'); }
      back.hash = '';
      checkReturn(back.href);
      for (const name of PARAMS) url.searchParams.delete(name);
      const state = randomState(crypto);
      url.searchParams.set('return', back.href);
      url.searchParams.set('state', state);
      if (verb) url.searchParams.set('verb', verb);
      store.setItem(key(state), JSON.stringify({ origin: url.origin, verb, expiresAt: now() + ttl }));
      return Object.freeze({ href: url.href, state });
    },
    /**
     * Check a `#r1.` fragment against its pending request (spec §3) and use the request up. Returns
     * `{from, verb, result}`, or null when the fragment is not a callback. The caller removes the fragment,
     * validates `result.ok` with its own validators and applies it only through a user action.
     */
    accept(hash) {
      const payload = parseCallbackFragment(hash);
      if (!payload) return null;
      const request = pending(payload.state);
      if (!request) fail('state_mismatch', 'This result answers no request made here, or it was already used.');
      store.removeItem(key(payload.state));
      if (payload.from !== request.origin) fail('from_mismatch', 'This result did not come from the app that was asked.');
      if (request.verb && payload.verb !== request.verb) fail('verb_mismatch', 'This result answers a different request.');
      if (!(now() <= request.expiresAt)) fail('expired', 'This request has expired. Ask again.');
      return Object.freeze({ from: payload.from, verb: payload.verb, result: payload.result });
    },
    /** Forget a pending request, e.g. when the user gives up waiting. */
    cancel(state) { if (typeof state === 'string' && STATE.test(state)) store.removeItem(key(state)); },
  });
}
