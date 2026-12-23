import { ServiceError, hostText } from './errors.js';
import { SERVICES } from './config.js';
import { cleanLine, isPlainObject } from '../core/validate.js';
import { KIB, MIB } from '../core/limits.js';

/**
 * devicebasedauth.org frame protocol v1 (device-based-auth `spec/frame.md`), releases 1.0–1.2, and release 1.4's
 * durable gate requests (device-based-auth B20 FK1, "Protocol v1.4 extension"): a request sent with `durable: true`
 * that a gate holds is answered `pending`; `gate_status`, `resume` and `cancel_gate` act on it later. The kit asks
 * for durable requests only from a frame that reports release 1.4 or later; older frames behave exactly as before.
 */
export const FRAME_VERSION = 1;
// A buffered response arrives as one chunk of up to 4 MiB; streamed chunks are at most 64 KiB. The frame keeps at
// most 8 durable gate requests per app origin.
export const FRAME_LIMITS = Object.freeze({
  message: MIB, control: 512 * KIB, chunk: 64 * KIB, buffered: 4 * MIB, body: MIB, requests: 16, streams: 4, label: 60, gateRequests: 8,
});
/** Does a frame's `ready.release` (e.g. "1.4") support durable gate requests? */
export function durableRelease(release) {
  const match = /(\d+)\.(\d+)$/.exec(String(release ?? ''));
  return Boolean(match) && (Number(match[1]) > 1 || Number(match[2]) >= 4);
}
const STATES = ['none', 'pending', 'active', 'gate_pending', 'revoked'];
/** States in which the frame accepts requests: a pending gate holds one request, not the session. */
export const REQUEST_STATES = Object.freeze(['active', 'gate_pending']);
/** Each site's DBA audience by its action prefix (`cronly:read` → cronly's audience): the configured sites, else the defaults. */
export const audiencesByPrefix = sites => Object.freeze(
  Object.fromEntries(Object.keys(SERVICES).map(name => [name, sites?.[name]?.audience ?? SERVICES[name].audience])));
const DEFAULT_AUDIENCES = audiencesByPrefix();
// Fixed kit text per frame error code; the frame's own `message` is never shown.
const FRAME_ERRORS = {
  unknown_type: 'devicebasedauth.org did not understand the request.',
  limit_exceeded: 'Too many or too large service requests. Try again shortly.',
  not_connected: 'Connect through devicebasedauth.org first.',
  forbidden_destination: 'devicebasedauth.org refused that destination.',
  forbidden_header: 'devicebasedauth.org refused a request header.',
  invalid_manifest: 'devicebasedauth.org refused the app manifest or its origin.',
  forbidden_action: 'devicebasedauth.org refused an action this app asked for.',
  consent_declined: 'Connection was declined.',
  enrollment_expired: 'The approval expired. Connect again.',
  gate_denied: 'The request was denied on devicebasedauth.org.',
  gate_timeout: 'Approval on devicebasedauth.org timed out.',
  revoked: 'This app’s device was revoked. Connect again.',
  storage_unavailable: 'devicebasedauth.org storage is unavailable in this browser.',
  network_error: 'The service could not be reached.',
  response_too_large: 'The service response was too large.',
  aborted: 'The request was cancelled.',
  gate_mismatch: 'That request does not match the one that was approved.',
  gate_unknown: 'devicebasedauth.org has no such waiting request.',
};
// Frame codes the kit reports under its own name.
const FRAME_CODES = { gate_not_found: 'gate_unknown' };
/** Gate request states as the kit names them. The frame's `pending`, `allowed`, `denied` and `expired` map onto them. */
export const GATE_STATES = Object.freeze(['waiting', 'ready', 'denied', 'expired', 'cancelled']);
export const FROM_FRAME = { pending: 'waiting', allowed: 'ready', denied: 'denied', expired: 'expired' };
export const GATE_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** A frame error in fixed text; `host` (default devicebasedauth.org) is the configured frame's host. */
export function frameError(frameCode, host) {
  const named = FRAME_CODES[frameCode] ?? frameCode, code = Object.hasOwn(FRAME_ERRORS, named) ? named : 'frame';
  return new ServiceError(code, hostText(FRAME_ERRORS[code] ?? 'devicebasedauth.org reported an error.', { dba: host }), { service: 'dba' });
}

/** A message's size as JSON text; one that is not JSON is too large for any limit. */
export function size(value) {
  try {
    return JSON.stringify(value).length;
  } catch { return Infinity; }
}
/** A copy of a list of short strings, or [] for anything else. */
function strings(value, max = 16) {
  const valid = Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && item.length <= 256);
  return valid ? [...value] : [];
}
/** Credential grants carry no audience; it follows from each action's site prefix (`cronly:read` → cronly.org). */
function grantAudience(grant, byPrefix = DEFAULT_AUDIENCES) {
  if (typeof grant.audience === 'string') return grant.audience.slice(0, 128);
  const prefixes = new Set(strings(grant.actions).map(action => action.split(':')[0]));
  return prefixes.size === 1 ? byPrefix[[...prefixes][0]] ?? '' : '';
}
function cleanGrants(value, byPrefix) {
  if (!Array.isArray(value) || value.length > 16) return [];
  return value.filter(isPlainObject).map(grant => {
    const monthly = isPlainObject(grant.limits) ? grant.limits.spend_usd_per_month : undefined;
    return {
      audience: grantAudience(grant, byPrefix),
      actions: strings(grant.actions),
      resources: strings(grant.resources, 64),
      ...(Number.isFinite(monthly) ? { limits: { spend_usd_per_month: monthly } } : {}),
    };
  });
}
/** `expires_at` is the credential's `exp` in epoch seconds; ISO text from older fakes is still read. */
function expiry(value) {
  if (Number.isFinite(value)) return value;
  const parsed = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}
/** A gate request as the frame describes it; never anything that could authorize a request. */
export function cleanGate(data) {
  if (!isPlainObject(data) || typeof data.gate_request !== 'string' || !GATE_ID.test(data.gate_request)) return null;
  return Object.freeze({ gateRequest: data.gate_request, state: GATE_STATES.includes(data.state) ? data.state : 'waiting',
    notBefore: expiry(data.not_before), expiresAt: expiry(data.expires_at), missing: cleanLine(data.missing, 200) });
}
export function cleanStatus(data, previous, byPrefix) {
  return Object.freeze({
    state: STATES.includes(data.state) ? data.state : 'none',
    audiences: strings(data.audiences),
    grants: cleanGrants(data.grants, byPrefix),
    expiresAt: expiry(data.expires_at),
    sharedOrigin: (data.shared_origin === undefined ? previous?.sharedOrigin : data.shared_origin) === true,
  });
}
