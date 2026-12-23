import { ServiceError } from './errors.js';
import { GATE_ID } from './dba.js';
import { HEX_DIGEST } from '../core/validate.js';
import { KIB } from '../core/limits.js';

/** Paid calls a gate holds on devicebasedauth.org (a P2PMFA circle, or a vault procedure through a `webhook` gate). */
export const PENDING_KEY = 'services:pending';
export const PENDING_LIMIT = 20;
export const PENDING_STATES = Object.freeze(['waiting', 'ready', 'done', 'denied', 'expired', 'cancelled', 'uncertain']);
const OPEN = ['waiting', 'ready'];
const RELEASED = ['denied', 'expired', 'cancelled'];
const LEASE = 60 * 1000;
const ID = /^[a-z0-9]{8,40}$/;
const OPERATION = /^[a-z]+(\.[a-z]+){1,3}$/;
const SERVICES = ['cronly', 'subetha', 'hashbin', 'notjustme'];
// Errors that mean the resumed request was not carried out; anything else after sending is uncertain. A resume the gate
// has not allowed yet reaches the site, which asks DBA and refuses it, so it comes back `gate_pending`.
const NOT_SENT = ['gate_pending', 'gate_mismatch', 'not_connected', 'limit_exceeded', 'forbidden_header', 'digest_mismatch'];

/**
 * SHA-256 over the method, the full URL, the content type and the body bytes. The kit checks a resumed request
 * against it before sending; the frame makes its own check of method, URL and body.
 */
export async function requestDigest(method, url, body, contentType = '') {
  const head = new TextEncoder().encode(`${method}\n${url}\n${contentType}\n`);
  const data = typeof body === 'string' ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array();
  const all = new Uint8Array(head.length + data.length);
  all.set(head);
  all.set(data, head.length);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', all)), b => b.toString(16).padStart(2, '0')).join('');
}

const finite = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
function validItem(item) {
  return item && typeof item === 'object' && ID.test(item.id) && SERVICES.includes(item.service) && OPERATION.test(item.operation)
    && typeof item.name === 'string' && item.name.length <= 128
      && HEX_DIGEST.test(item.digest) && (item.key === null || GATE_ID.test(item.key)) && GATE_ID.test(item.gateRequest)
        && typeof item.budgetId === 'string' && GATE_ID.test(item.budgetId)
        && Number.isFinite(item.cost) && item.cost >= 0 && PENDING_STATES.includes(item.state) && typeof item.missing === 'string'
          && item.missing.length <= 200 && Number.isSafeInteger(item.created);
}
const view = item => Object.freeze({ id: item.id, service: item.service, operation: item.operation, name: item.name, digest: item.digest, state: item.state,
  notBefore: finite(item.notBefore), expiresAt: finite(item.expiresAt), missing: item.missing, cost: item.cost, created: item.created });

/**
 * Pending operations. Only non-secret ids are stored (prefixed localStorage): never a request body, credential or proof.
 * Resuming re-runs the original call with the original arguments; the transport checks the rebuilt request against
 * the stored digest and the frame checks it again before sending it once, with the original idempotency key.
 */
export function createPending({ storage, budget, frame, now = () => Date.now(), tab = crypto.randomUUID(), events = globalThis }) {
  const listeners = new Set();
  function read() {
    const raw = storage.getItem(PENDING_KEY);
    if (raw === null || raw.length > 64 * KIB) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(validItem).slice(0, PENDING_LIMIT) : [];
    } catch { return []; }
  }
  function write(items) {
    storage.setItem(PENDING_KEY, JSON.stringify(items));
    for (const listener of [...listeners]) {
      try {
        listener(items.map(view));
      } catch {}
    }
  }
  function update(id, change) {
    const items = read(), item = items.find(entry => entry.id === id);
    if (!item) return null;
    change(item);
    write(items);
    return item;
  }
  // Another tab's change: the same list, read again.
  const onStorage = event => {
    if (event?.key === storage.prefix + PENDING_KEY) for (const listener of [...listeners]) {
      try {
        listener(read().map(view));
      } catch {}
    }
  };
  events?.addEventListener?.('storage', onStorage);
  /** Applies a state the frame reported. Released reservations go back to the budget. */
  function apply(id, gate) {
    return update(id, item => {
      if (!OPEN.includes(item.state)) return;
      const next = gate.state;
      item.state = next;
      item.missing = gate.missing || (RELEASED.includes(next) ? '' : item.missing);
      item.notBefore = gate.notBefore ?? item.notBefore;
      item.expiresAt = gate.expiresAt ?? item.expiresAt;
      item.lease = null;
      if (RELEASED.includes(next)) {
        try {
          budget.adjust(item.budgetId, 0);
        } catch {}
      }
    });
  }
  const notFound = () => new ServiceError('not_found', 'There is no such waiting request.');
  return Object.freeze({
    /** Records a held call. Called by the transport when the frame answers `pending`. */
    hold({ service, operation, args, confirmed, key, budgetId, digest, gate }) {
      let items = read();
      if (items.length >= PENDING_LIMIT) {
        // Drop the oldest finished items first; a list full of open ones refuses another.
        const finished = items.filter(item => !OPEN.includes(item.state)).sort((a, b) => a.created - b.created);
        while (items.length >= PENDING_LIMIT && finished.length) {
          const drop = finished.shift();
          items = items.filter(item => item !== drop);
        }
        if (items.length >= PENDING_LIMIT) throw new ServiceError('limit_exceeded', 'Too many requests are waiting for approval. Cancel one first.');
      }
      const name = typeof args?.[0] === 'string' ? args[0].slice(0, 128) : '';
      const item = {
        id: crypto.randomUUID().replaceAll('-', ''), service, operation, name, digest, key: key ?? null, gateRequest: gate.gateRequest,
        budgetId, cost: confirmed,
        state: 'waiting', notBefore: gate.notBefore, expiresAt: gate.expiresAt, missing: gate.missing, created: now(), lease: null,
      };
      if (!validItem(item)) throw new ServiceError('invalid_response', `${frame?.host ?? 'devicebasedauth.org'} described the waiting request incorrectly.`);
      items.push(item);
      write(items);
      return item.id;
    },
    /** The reservation a resumed call uses instead of a fresh quote. One tab at a time. */
    claim(id, operation, args) {
      const items = read(), item = items.find(entry => entry.id === id);
      if (!item) throw notFound();
      if (item.operation !== operation || (item.name && args?.[0] !== item.name))
        throw new ServiceError('invalid', 'Resume a waiting request with the same call and arguments.');
      if (!OPEN.includes(item.state)) throw new ServiceError('invalid', `That request is ${item.state}; it cannot be sent again.`);
      if (item.lease && item.lease.tab !== tab && item.lease.until > now()) throw new ServiceError('busy', 'Another tab is sending that request.');
      item.lease = { tab, until: now() + LEASE };
      write(items);
      const release = () => update(id, entry => {
        if (entry.lease?.tab === tab) entry.lease = null;
      });
      return Object.freeze({
        operation, args, confirmed: item.cost, key: item.key, resuming: true, gateRequest: item.gateRequest, digest: item.digest,
        settle(actual) { if (actual !== null && actual !== undefined) budget.adjust(item.budgetId, actual); },
        /** The frame answered with the service's reply: the request was sent. */
        sent() {
          update(id, entry => {
            entry.state = 'done';
            entry.lease = null;
          });
        },
        /** The resumed request failed; before sending it stays open, after sending it is uncertain. */
        failed(error) {
          if (error?.code === 'gate_unknown') return apply(id, { state: 'expired' });
          if (error?.code === 'gate_denied') return apply(id, { state: 'denied' });
          if (error?.code === 'gate_pending' && error.gate) {
            release();
            return apply(id, { ...error.gate, state: 'waiting' });
          }
          if (NOT_SENT.includes(error?.code)) return release();
          return update(id, entry => {
            entry.state = 'uncertain';
            entry.lease = null;
          });
        },
        release,
      });
    },
    list() { return read().map(view); },
    /** Items still waiting or ready (the frame keeps at most FRAME_LIMITS.gateRequests of them). */
    openCount() { return read().filter(item => OPEN.includes(item.state)).length; },
    get(id) {
      const item = read().find(entry => entry.id === id);
      return item ? view(item) : null;
    },
    /** Asks the frame for each open item's state. Items the frame no longer knows have expired. */
    async refresh() {
      for (const item of read().filter(entry => OPEN.includes(entry.state))) {
        try {
          apply(item.id, await frame.gateStatus(item.gateRequest));
        } catch (error) {
          if (error?.code === 'gate_unknown') apply(item.id, { state: 'expired' });
          else throw error;
        }
      }
      return read().map(view);
    },
    /** Withdraws a waiting request on devicebasedauth.org and releases its reservation. */
    async cancel(id) {
      const item = read().find(entry => entry.id === id);
      if (!item) throw notFound();
      if (!OPEN.includes(item.state)) return view(item);
      let gate;
      try {
        gate = await frame.cancelGate(item.gateRequest);
      } catch (error) {
        if (error?.code !== 'gate_unknown') throw error;
        gate = { state: 'expired' };
      }
      return view(apply(id, gate) ?? item);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      listeners.clear();
      events?.removeEventListener?.('storage', onStorage);
    },
  });
}

/** The error a caller of a held paid call sees inside the kit; public methods turn it into `{pending: id}`. */
export function heldError(id) {
  const error = new ServiceError('gate_pending', 'This request is waiting for approval on devicebasedauth.org.');
  error.pending = id;
  return error;
}
