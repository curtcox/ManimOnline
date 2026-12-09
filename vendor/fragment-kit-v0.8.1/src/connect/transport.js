import { ServiceError } from './errors.js';
import { SERVICES } from './config.js';
import { readResponse } from '../core/bytes.js';
import { requestDigest, heldError } from './gated.js';
import { FRAME_LIMITS } from './dba.js';

export const RESPONSE_LIMIT = 4 * 1024 * 1024;
export const LINE_LIMIT = 64 * 1024;
/** Each site's own pages, from its devicebasedauth.org discovery (`link_url`, `deposit_url`). Fixed here, never taken from a response. */
export const LINK_PAGES = Object.freeze({ cronly: 'https://cronly.org/app.html#account', subetha: 'https://subetha.us/console/#tab=devices', hashbin: 'https://hashbin.org/account#dba' });
export const DEPOSIT_PAGES = Object.freeze({ cronly: 'https://cronly.org/app.html#account', subetha: 'https://subetha.us/console/#tab=billing', hashbin: 'https://hashbin.org/deposit.html' });
const HEADERS = ['Accept', 'Content-Type', 'Idempotency-Key', 'If-None-Match', 'Last-Event-ID', 'X-Dry-Run'];
const LABELS = { cronly: 'cronly', subetha: 'subetha', hashbin: 'HashBin', notjustme: 'notjustme.us' };
const STATUS_CODES = { 401: 'unauthorized', 402: 'payment_required', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 413: 'too_large', 429: 'rate_limited', 503: 'unavailable' };
const MESSAGES = {
  unauthorized: 'was not authorized. Connect again.', payment_required: 'needs more account balance.', forbidden: 'refused this request for this app.',
  not_found: 'has no such item.', conflict: 'reported a conflicting change. Refresh and try again.', too_large: 'refused an oversized request.',
  rate_limited: 'is rate limiting requests. Try again shortly.', unavailable: 'is temporarily unavailable. Try again later.', http: 'request failed.',
};
/** Fixed text for the machine codes sites send; anything else falls back to the status text. */
const DETAILS = {
  insufficient_balance: 'needs more account balance.', budget_day: "reached this job's daily budget.", budget_month: "reached this job's monthly budget.",
  key_budget_day: "reached this app's daily spending limit.", key_budget_month: "reached this app's monthly spending limit.", spending_limit_exceeded: "reached this app's monthly spending limit.",
  job_disabled: 'has this job paused. Resume it first.', overlap: 'is still running this job.', run_rate_limit: 'allows one manual run per minute for each job. Try again shortly.',
  concurrency_limit: 'is running too many jobs at once. Try again shortly.', job_access_unavailable: "has no active devicebasedauth.org access for this job yet. Approve it first.",
  job_creator_unknown: 'has no authorizing credential for this job. Save it again from this app.', unknown_action: "does not have this job's action. Save the action first.",
  idempotency_conflict: 'already used this request for a different change.', resource_scoped_action: 'accepts only plain HTTP actions without variables or secrets from this app.',
  blocked_destination: 'refused that destination address.', invalid_cron: 'refused that schedule.', cost_brake: 'paused spending for now. Try again later.',
  online_required: 'needs an online devicebasedauth.org decision it cannot ask for yet.', online_decision_required: 'needs an online devicebasedauth.org decision it cannot ask for yet.',
  dba_denied: 'was denied on devicebasedauth.org.', gate_pending: 'is waiting for your approval on devicebasedauth.org.', agent_not_allowed: 'refuses this request from an automated browser.',
  max_cost_exceeded: 'would cost more than the confirmed price. Get a new price.', retention_cap: 'refused that retention period.', alias_taken: 'already has that name in use.',
  trigger_limit: 'allows at most 100 triggers for each job.', name_taken: 'already has that name in use.', alias_limit: 'allows no more personal aliases on this account.',
  change_limit: 'allows 100 alias changes a day. Try again tomorrow.', alias_expired: 'has let that alias expire. Renew it on HashBin first.', invalid_cid: 'refused that CID.',
  request_id_conflict: 'already used this request for a different purchase.', account_suspended: 'has suspended this account.',
};
/** USD from integer micro-dollars in a response: the J8 `X-Cost-Microdollars` header first, then the named JSON fields. */
export function costOf(headers, json, fields = ['cost_microdollars']) {
  const header = usd(headers?.get?.('x-cost-microdollars') ?? undefined);
  if (header !== null) return header;
  for (const field of fields) { const value = usd(json?.[field]); if (value !== null) return value; }
  return null;
}

const decodeJSON = (bytes, service) => {
  if (!bytes.length) return null;
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new ServiceError('invalid_response', `${LABELS[service]} sent an invalid response.`, { service }); }
};
/** Maps an HTTP error to fixed text. Only short machine codes are read from the body. */
export function httpError(service, status, json, headers) {
  const code = typeof json?.code === 'string' ? json.code : typeof json?.error === 'string' ? json.error : '';
  const label = LABELS[service];
  // A failed metered request may still be charged; the caller records `cost`.
  const cost = costOf(headers, json);
  if (code === 'account_not_linked' || json?.reason === 'account_not_linked') {
    const error = new ServiceError('not_linked', `Your devicebasedauth.org account is not linked to ${label}. Link it on ${label}, then try again.`, { service, status });
    error.linkUrl = LINK_PAGES[service]; if (cost !== null) error.cost = cost; return error;
  }
  // HashBin answers an alias purchase it cannot pay for with 400 insufficient_balance.
  const kind = code === 'insufficient_balance' ? 'payment_required' : STATUS_CODES[status] ?? 'http';
  const detail = /^[a-z_]{1,64}$/.test(code) ? code : null;
  const error = new ServiceError(kind, `${label} ${(detail && DETAILS[detail]) || MESSAGES[kind]} (HTTP ${status})`, { service, status });
  if (detail) error.detail = detail;
  if (cost !== null) error.cost = cost;
  if (kind === 'payment_required') {
    error.depositUrl = DEPOSIT_PAGES[service];
    const cents = Number.isSafeInteger(json?.required_cents) && json.required_cents >= 0 ? json.required_cents / 100 : null;
    const required = usd(json?.required_microdollars) ?? usd(json?.needed_microdollars) ?? cents;
    if (required !== null) error.required = required;
  }
  return error;
}

export function createTransport({ frame, timeout = 30000, onBalance = () => {}, pending = null }) {
  /**
   * `paid` is the call's reservation. A gate that holds the request (frame release 1.4) turns into a pending operation;
   * a reservation from `paid.reserve(..., {pending})` resumes that operation instead of sending a new request.
   */
  async function sendRequest(request, { service, paid, stream }) {
    if (paid?.resuming) {
      if (await requestDigest(request.method, request.url, request.body, request.headers['Content-Type']) !== paid.digest) {
        paid.release();
        throw new ServiceError('digest_mismatch', 'That is not the request that is waiting for approval. Resume it with the same document and options.', { service });
      }
      let response;
      try { response = await frame.resume({ gateRequest: paid.gateRequest, ...request }); }
      catch (error) { paid.failed(error); throw error; }
      paid.sent();
      return response;
    }
    // A durable request only where a hold can be kept: a paid, buffered call, with room in the frame's 8 per origin.
    const durable = Boolean(paid && pending && !stream && frame.durable && pending.openCount() < FRAME_LIMITS.gateRequests);
    try { return await frame.request({ ...request, stream, durable }); }
    catch (error) {
      if (!(error instanceof ServiceError) || error.code !== 'gate_pending' || !error.gate || !paid || !pending || stream) throw error;
      const digest = await requestDigest(request.method, request.url, request.body, request.headers['Content-Type']);
      let id;
      try { id = pending.hold({ service, operation: paid.operation, args: paid.args, confirmed: paid.confirmed, key: paid.key, budgetId: paid.budgetId, digest, gate: error.gate }); }
      catch (failure) { frame.cancelGate(error.gate.gateRequest).catch(() => {}); paid.settle(0); throw failure; }
      throw heldError(id);
    }
  }
  async function send({ service, method = 'GET', path, query, body, raw, contentType, headers = {}, signal, stream = false, maxBytes = RESPONSE_LIMIT, paid }) {
    const info = SERVICES[service];
    if (!info || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new ServiceError('config', 'Invalid service request.');
    const url = new URL(path, info.origin);
    for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    if (url.origin !== info.origin) throw new ServiceError('config', 'Invalid service request.');
    // The owner may approve fewer sites than the app asked for; say so instead of sending a doomed request.
    const granted = frame.audiences;
    if (granted && !granted.includes(info.audience)) throw new ServiceError('not_granted', `This app's devicebasedauth.org approval does not include ${LABELS[service]}. Connect again to ask for it.`, { service });
    const outgoing = {};
    for (const [name, value] of Object.entries(headers)) { if (!HEADERS.includes(name)) throw new ServiceError('config', 'Invalid service request header.'); outgoing[name] = String(value); }
    let text;
    if (body !== undefined) { text = JSON.stringify(body); outgoing['Content-Type'] = 'application/json'; }
    // Raw bytes (HashBin content) with the caller's content type.
    else if (raw !== undefined) {
      if (!(raw instanceof Uint8Array) || typeof contentType !== 'string' || !/^[\x21-\x7e][\x20-\x7e]{0,254}$/.test(contentType)) throw new ServiceError('config', 'Invalid service request body.');
      text = raw; outgoing['Content-Type'] = contentType;
    }
    const signals = [signal, stream ? null : AbortSignal.timeout(timeout)].filter(Boolean);
    const combined = signals.length ? AbortSignal.any(signals) : undefined;
    const response = await sendRequest({ method, url: url.href, headers: outgoing, body: text, signal: combined }, { service, paid, stream });
    if (stream && response.ok) return response;
    let bytes;
    try { bytes = await readResponse(response, response.ok ? maxBytes : LINE_LIMIT); }
    catch (error) {
      if (error instanceof ServiceError) throw error;
      if (combined?.aborted) throw combined.reason;
      throw new ServiceError('response_too_large', `${LABELS[service]} sent too much data.`, { service });
    }
    if (!response.ok) { let json = null; try { json = decodeJSON(bytes, service); } catch {} throw httpError(service, response.status, json, response.headers); }
    const json = decodeJSON(bytes, service);
    const balance = usd(response.headers.get('x-balance-microdollars') ?? undefined) ?? usd(json?.balance_microdollars);
    if (balance !== null) onBalance(service, balance);
    return { status: response.status, headers: response.headers, json };
  }
  return Object.freeze({ send });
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
        const line = pending.slice(0, index).trim(); pending = pending.slice(index + 1);
        if (line.length > maxLine) throw new ServiceError('response_too_large', 'A message was too large.', { service });
        if (line) yield parseLine(line, service);
      }
      if (pending.length > maxLine) throw new ServiceError('response_too_large', 'A message was too large.', { service });
    }
    const last = (pending + decoder.decode()).trim();
    if (last) yield parseLine(last, service);
  } finally { try { await reader.cancel(); } catch {} reader.releaseLock?.(); }
}
function parseLine(line, service) {
  try { return JSON.parse(line); } catch { throw new ServiceError('invalid_response', `${LABELS[service]} sent an invalid message.`, { service }); }
}
/** USD from integer micro-dollars (J8 `*_microdollars`, subetha `x-cost-micros` / `estimate_usd_micros`). */
export function usd(micros) {
  const value = typeof micros === 'string' && /^\d{1,15}$/.test(micros) ? Number(micros) : micros;
  return Number.isSafeInteger(value) && value >= 0 ? value / 1e6 : null;
}
