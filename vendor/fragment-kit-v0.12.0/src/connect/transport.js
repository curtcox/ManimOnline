import { ServiceError, hostText } from './errors.js';
import { SERVICES, serviceSite } from './config.js';
import { readResponse } from '../core/bytes.js';
import { requestDigest, heldError } from './gated.js';
import { FRAME_LIMITS } from './dba.js';
import { CONTENT_TYPE } from '../core/validate.js';

export const RESPONSE_LIMIT = FRAME_LIMITS.buffered;
export const LINE_LIMIT = FRAME_LIMITS.chunk;
/**
 * Each site's own pages, from its devicebasedauth.org discovery (`link_url`, `deposit_url`): fixed paths on the
 * site's configured origin, never taken from a response.
 */
const LINK_PATHS = Object.freeze({ cronly: '/app.html#account', subetha: '/console/#tab=devices', hashbin: '/account#dba' });
const DEPOSIT_PATHS = Object.freeze({ cronly: '/app.html#account', subetha: '/console/#tab=billing', hashbin: '/deposit.html' });
const page = (paths, service, sites) => paths[service] ? (sites?.[service]?.origin ?? serviceSite(service).origin) + paths[service] : undefined;
/** The page where a person links their DBA account to `service`, on its configured origin (`sites` from the validated config). */
export const linkPage = (service, sites) => page(LINK_PATHS, service, sites);
/** The page where a person adds balance on `service`. */
export const depositPage = (service, sites) => page(DEPOSIT_PATHS, service, sites);
/** The default instances' pages. */
export const LINK_PAGES = Object.freeze(Object.fromEntries(Object.keys(LINK_PATHS).map(name => [name, linkPage(name)])));
export const DEPOSIT_PAGES = Object.freeze(Object.fromEntries(Object.keys(DEPOSIT_PATHS).map(name => [name, depositPage(name)])));
const HEADERS = ['Accept', 'Content-Type', 'Idempotency-Key', 'If-None-Match', 'Last-Event-ID', 'X-Dry-Run'];
const LABELS = { cronly: 'cronly', subetha: 'subetha', hashbin: 'HashBin', notjustme: 'notjustme.us' };
const STATUS_CODES = {
  401: 'unauthorized', 402: 'payment_required', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 410: 'gone', 413: 'too_large',
  429: 'rate_limited', 503: 'unavailable',
};
const MESSAGES = {
  unauthorized: 'was not authorized. Connect again.', payment_required: 'needs more account balance.', forbidden: 'refused this request for this app.',
  not_found: 'has no such item.', conflict: 'reported a conflicting change. Refresh and try again.', gone: 'no longer has that item.',
  too_large: 'refused an oversized request.',
  rate_limited: 'is rate limiting requests. Try again shortly.', unavailable: 'is temporarily unavailable. Try again later.', http: 'request failed.',
};
/** Fixed text for the machine codes sites send; anything else falls back to the status text. */
const DETAILS = {
  insufficient_balance: 'needs more account balance.', budget_day: "reached this job's daily budget.", budget_month: "reached this job's monthly budget.",
  key_budget_day: "reached this app's daily spending limit.", key_budget_month: "reached this app's monthly spending limit.",
  spending_limit_exceeded: "reached this app's monthly spending limit.",
  job_disabled: 'has this job paused. Resume it first.', overlap: 'is still running this job.',
  run_rate_limit: 'allows one manual run per minute for each job. Try again shortly.',
  concurrency_limit: 'is running too many jobs at once. Try again shortly.',
  job_access_unavailable: "has no active devicebasedauth.org access for this job yet. Approve it first.",
  job_creator_unknown: 'has no authorizing credential for this job. Save it again from this app.',
  unknown_action: "does not have this job's action. Save the action first.",
  idempotency_conflict: 'already used this request for a different change.',
  resource_scoped_action: 'accepts only plain HTTP actions without variables or secrets from this app.',
  blocked_destination: 'refused that destination address.', invalid_cron: 'refused that schedule.', cost_brake: 'paused spending for now. Try again later.',
  online_required: 'needs an online devicebasedauth.org decision it cannot ask for yet.',
  online_decision_required: 'needs an online devicebasedauth.org decision it cannot ask for yet.',
  dba_denied: 'was denied on devicebasedauth.org.', gate_pending: 'is waiting for your approval on devicebasedauth.org.',
  agent_not_allowed: 'refuses this request from an automated browser.',
  max_cost_exceeded: 'would cost more than the confirmed price. Get a new price.', retention_cap: 'refused that retention period.',
  alias_taken: 'already has that name in use.',
  trigger_limit: 'allows at most 100 triggers for each job.', name_taken: 'already has that name in use.',
  alias_limit: 'allows no more personal aliases on this account.',
  alias_changed: 'has a newer version under that name.', alias_not_found: 'has no such name on your account.',
  reserved_name: 'reserves that name. Choose another.',
  share_ended: 'says that name is no longer shared with you.',
  invite_not_found: 'has no such invitation. It may have been used or have expired; ask for a new one.',
  wrong_code: 'did not accept that code. Check it and try again.', invalid_label: 'needs a name of 1–40 characters to show beside your changes.',
  member_limit: 'allows no more people on that name.', invite_limit: 'allows no more open invitations for that name.',
  own_alias: 'says that name is already yours.', already_joined: 'says you already joined that name.',
  change_limit: 'allows no more changes to names on that account today. Try again tomorrow.',
  alias_expired: 'has let that alias expire. Renew it on HashBin first.', invalid_cid: 'refused that CID.',
  request_id_conflict: 'already used this request for a different purchase.', account_suspended: 'has suspended this account.',
};
/** USD from integer micro-dollars in a response: the J8 `X-Cost-Microdollars` header first, then the named JSON fields. */
export function costOf(headers, json, fields = ['cost_microdollars']) {
  const header = usd(headers?.get?.('x-cost-microdollars') ?? undefined);
  if (header !== null) return header;
  for (const field of fields) {
    const value = usd(json?.[field]);
    if (value !== null) return value;
  }
  return null;
}

const decodeJSON = (bytes, service) => {
  if (!bytes.length) return null;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { throw new ServiceError('invalid_response', `${LABELS[service]} sent an invalid response.`, { service }); }
};
/** Maps an HTTP error to fixed text. Only short machine codes are read from the body. */
export function httpError(service, status, json, headers, sites) {
  const code = typeof json?.code === 'string' ? json.code : typeof json?.error === 'string' ? json.error : '';
  const label = LABELS[service];
  // A failed metered request may still be charged; the caller records `cost`.
  const cost = costOf(headers, json);
  if (code === 'account_not_linked' || json?.reason === 'account_not_linked') {
    const error = new ServiceError('not_linked', `Your devicebasedauth.org account is not linked to ${label}. Link it on ${label}, then try again.`,
      { service, status });
    error.linkUrl = linkPage(service, sites);
    if (cost !== null) error.cost = cost;
    return error;
  }
  // HashBin answers an alias purchase it cannot pay for with 400 insufficient_balance.
  const kind = code === 'insufficient_balance' ? 'payment_required' : STATUS_CODES[status] ?? 'http';
  const detail = /^[a-z_]{1,64}$/.test(code) ? code : null;
  const error = new ServiceError(kind, `${label} ${(detail && DETAILS[detail]) || MESSAGES[kind]} (HTTP ${status})`, { service, status });
  if (detail) error.detail = detail;
  // What a name points at now, when a change was refused because it moved (hashbin.js checks it).
  if (detail === 'alias_changed' && json.current && typeof json.current === 'object') error.current = json.current;
  if (cost !== null) error.cost = cost;
  if (kind === 'payment_required') {
    error.depositUrl = depositPage(service, sites);
    const cents = Number.isSafeInteger(json?.required_cents) && json.required_cents >= 0 ? json.required_cents / 100 : null;
    const required = usd(json?.required_microdollars) ?? usd(json?.needed_microdollars) ?? cents;
    if (required !== null) error.required = required;
  }
  return error;
}

/** The hosts text should name: the frame's, and each service's configured audience. */
export function serviceHosts(frame, sites) {
  const hosts = { dba: frame?.host ?? 'devicebasedauth.org' };
  for (const name of Object.keys(SERVICES)) hosts[name] = (sites?.[name] ?? serviceSite(name)).audience;
  return Object.freeze(hosts);
}
export function createTransport({ frame, sites, timeout = 30000, onBalance = () => {}, pending = null }) {
  const hosts = serviceHosts(frame, sites);
  /**
   * `paid` is the call's reservation. A gate that holds the request (frame release 1.4) turns into a pending operation;
   * a reservation from `paid.reserve(..., {pending})` resumes that operation instead of sending a new request.
   */
  async function sendRequest(request, { service, paid, stream }) {
    if (paid?.resuming) {
      if (await requestDigest(request.method, request.url, request.body, request.headers['Content-Type']) !== paid.digest) {
        paid.release();
        throw new ServiceError('digest_mismatch', 'That is not the request that is waiting for approval. Resume it with the same document and options.',
          { service });
      }
      let response;
      try {
        response = await frame.resume({ gateRequest: paid.gateRequest, ...request });
      } catch (error) {
        paid.failed(error);
        throw error;
      }
      paid.sent();
      return response;
    }
    // A durable request only where a hold can be kept: a paid, buffered call, with room in the frame's 8 per origin.
    const durable = Boolean(paid && pending && !stream && frame.durable && pending.openCount() < FRAME_LIMITS.gateRequests);
    try {
      return await frame.request({ ...request, stream, durable });
    } catch (error) {
      if (!(error instanceof ServiceError) || error.code !== 'gate_pending' || !error.gate || !paid || !pending || stream) throw error;
      const digest = await requestDigest(request.method, request.url, request.body, request.headers['Content-Type']);
      let id;
      try {
        id = pending.hold({
          service, operation: paid.operation, args: paid.args, confirmed: paid.confirmed, key: paid.key, budgetId: paid.budgetId, digest,
          gate: error.gate,
        });
      } catch (failure) {
        frame.cancelGate(error.gate.gateRequest).catch(() => {});
        paid.settle(0);
        throw failure;
      }
      throw heldError(id);
    }
  }
  async function sendOnce({
      service, method = 'GET', path, query, body, raw, contentType, headers = {}, signal, stream = false, maxBytes = RESPONSE_LIMIT, paid,
  }) {
    const info = SERVICES[service] ? (sites?.[service]?.origin ? sites[service] : serviceSite(service)) : null;
    if (!info || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new ServiceError('config', 'Invalid service request.');
    const url = new URL(path, info.origin);
    for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    if (url.origin !== info.origin) throw new ServiceError('config', 'Invalid service request.');
    // The owner may approve fewer sites than the app asked for; say so instead of sending a doomed request.
    const granted = frame.audiences;
    if (granted && !granted.includes(info.audience))
      throw new ServiceError('not_granted', `This app's devicebasedauth.org approval does not include ${LABELS[service]}. Connect again to ask for it.`,
        { service });
    const outgoing = {};
    for (const [name, value] of Object.entries(headers)) {
      if (!HEADERS.includes(name)) throw new ServiceError('config', 'Invalid service request header.');
      outgoing[name] = String(value);
    }
    let text;
    if (body !== undefined) {
      text = JSON.stringify(body);
      outgoing['Content-Type'] = 'application/json';
    }
    // Raw bytes (HashBin content) with the caller's content type.
    else if (raw !== undefined) {
      if (!(raw instanceof Uint8Array) || typeof contentType !== 'string' || !CONTENT_TYPE.test(contentType))
        throw new ServiceError('config', 'Invalid service request body.');
      text = raw;
      outgoing['Content-Type'] = contentType;
    }
    const signals = [signal, stream ? null : AbortSignal.timeout(timeout)].filter(Boolean);
    const combined = signals.length ? AbortSignal.any(signals) : undefined;
    const response = await sendRequest({ method, url: url.href, headers: outgoing, body: text, signal: combined }, { service, paid, stream });
    if (stream && response.ok) return response;
    let bytes;
    try {
      bytes = await readResponse(response, response.ok ? maxBytes : LINE_LIMIT);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (combined?.aborted) throw combined.reason;
      throw new ServiceError('response_too_large', `${LABELS[service]} sent too much data.`, { service });
    }
    if (!response.ok) {
      let json = null;
      try {
        json = decodeJSON(bytes, service);
      } catch {}
      throw httpError(service, response.status, json, response.headers, sites);
    }
    const json = decodeJSON(bytes, service);
    const balance = usd(response.headers.get('x-balance-microdollars') ?? undefined) ?? usd(json?.balance_microdollars);
    if (balance !== null) onBalance(service, balance);
    return { status: response.status, headers: response.headers, json };
  }
  /** Every error from a request names the configured hosts instead of the defaults. */
  async function send(request) {
    try {
      return await sendOnce(request);
    } catch (error) {
      if (error instanceof ServiceError) error.message = hostText(error.message, hosts);
      throw error;
    }
  }
  return Object.freeze({ send, hosts });
}

/** Bounded NDJSON reader. Each line is limited before it is decoded. */
export async function* ndjson(response, { service, maxLine = LINE_LIMIT } = {}) {
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index).trim();
        pending = pending.slice(index + 1);
        if (line.length > maxLine) throw new ServiceError('response_too_large', 'A message was too large.', { service });
        if (line) yield parseLine(line, service);
      }
      if (pending.length > maxLine) throw new ServiceError('response_too_large', 'A message was too large.', { service });
    }
    const last = (pending + decoder.decode()).trim();
    if (last) yield parseLine(last, service);
  } finally {
    try {
      await reader.cancel();
    } catch {}
    reader.releaseLock?.();
  }
}
function parseLine(line, service) {
  try {
    return JSON.parse(line);
  } catch { throw new ServiceError('invalid_response', `${LABELS[service]} sent an invalid message.`, { service }); }
}
/** USD from integer micro-dollars (J8 `*_microdollars`, subetha `x-cost-micros` / `estimate_usd_micros`). */
export function usd(micros) {
  const value = typeof micros === 'string' && /^\d{1,15}$/.test(micros) ? Number(micros) : micros;
  return Number.isSafeInteger(value) && value >= 0 ? value / 1e6 : null;
}
