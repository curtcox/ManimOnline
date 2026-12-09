import { ServiceError } from './errors.js';
import { createDialog, element } from '../ui/dialog.js';
import { SERVICES } from './config.js';

/**
 * devicebasedauth.org frame protocol v1 (device-based-auth `spec/frame.md`), releases 1.0–1.2, and release 1.4's
 * durable gate requests (device-based-auth B20 FK1, "Protocol v1.4 extension"): a request sent with `durable: true`
 * that a gate holds is answered `pending`; `gate_status`, `resume` and `cancel_gate` act on it later. The kit asks
 * for durable requests only from a frame that reports release 1.4 or later; older frames behave exactly as before.
 */
export const FRAME_VERSION = 1;
// A buffered response arrives as one chunk of up to 4 MiB; streamed chunks are at most 64 KiB. The frame keeps at
// most 8 durable gate requests per app origin.
export const FRAME_LIMITS = Object.freeze({ message: 1024 * 1024, control: 512 * 1024, chunk: 64 * 1024, buffered: 4 * 1024 * 1024, body: 1024 * 1024, requests: 16, streams: 4, label: 60, gateRequests: 8 });
/** Does a frame's `ready.release` (e.g. "1.4") support durable gate requests? */
export function durableRelease(release) {
  const match = /(\d+)\.(\d+)$/.exec(String(release ?? ''));
  return Boolean(match) && (Number(match[1]) > 1 || Number(match[2]) >= 4);
}
const STATES = ['none', 'pending', 'active', 'gate_pending', 'revoked'];
/** States in which the frame accepts requests: a pending gate holds one request, not the session. */
export const REQUEST_STATES = Object.freeze(['active', 'gate_pending']);
const AUDIENCE_BY_PREFIX = Object.freeze(Object.fromEntries(Object.values(SERVICES).map(info => [info.audience.split('.')[0], info.audience])));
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
const FROM_FRAME = { pending: 'waiting', allowed: 'ready', denied: 'denied', expired: 'expired' };
const GATE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const frameError = frameCode => {
  const code = FRAME_CODES[frameCode] ?? frameCode;
  return new ServiceError(Object.hasOwn(FRAME_ERRORS, code) ? code : 'frame', FRAME_ERRORS[code] ?? 'devicebasedauth.org reported an error.', { service: 'dba' });
};

const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const ID = /^[A-Za-z0-9_-]{1,64}$/;
function size(value) { try { return JSON.stringify(value).length; } catch { return Infinity; } }
function randomId() { const bytes = crypto.getRandomValues(new Uint8Array(12)); return Array.from(bytes, b => (b % 36).toString(36)).join(''); }
const strings = (value, max = 16, length = 256) => Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && item.length <= length) ? [...value] : [];
/** Credential grants carry no audience; it follows from each action's site prefix (`cronly:read` → cronly.org). */
function grantAudience(grant) {
  if (typeof grant.audience === 'string') return grant.audience.slice(0, 128);
  const prefixes = new Set(strings(grant.actions).map(action => action.split(':')[0]));
  return prefixes.size === 1 ? AUDIENCE_BY_PREFIX[[...prefixes][0]] ?? '' : '';
}
function cleanGrants(value) {
  if (!Array.isArray(value) || value.length > 16) return [];
  return value.filter(plain).map(g => ({ audience: grantAudience(g), actions: strings(g.actions), resources: strings(g.resources, 64), ...(plain(g.limits) && Number.isFinite(g.limits.spend_usd_per_month) ? { limits: { spend_usd_per_month: g.limits.spend_usd_per_month } } : {}) }));
}
/** `expires_at` is the credential's `exp` in epoch seconds; ISO text from older fakes is still read. */
function expiry(value) {
  if (Number.isFinite(value)) return value;
  const parsed = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}
const cleanText = (value, max) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, max) : '';
/** A gate request as the frame describes it; never anything that could authorize a request. */
export function cleanGate(data) {
  if (!plain(data) || typeof data.gate_request !== 'string' || !GATE_ID.test(data.gate_request)) return null;
  return Object.freeze({ gateRequest: data.gate_request, state: GATE_STATES.includes(data.state) ? data.state : 'waiting',
    notBefore: expiry(data.not_before), expiresAt: expiry(data.expires_at), missing: cleanText(data.missing, 200) });
}
function cleanStatus(data, previous) {
  return Object.freeze({ state: STATES.includes(data.state) ? data.state : 'none', audiences: strings(data.audiences), grants: cleanGrants(data.grants),
    expiresAt: expiry(data.expires_at), sharedOrigin: data.shared_origin === undefined ? previous?.sharedOrigin === true : data.shared_origin === true });
}

/** Browser attachment: a lazily created iframe inside the kit dialog, shown only when the frame asks. */
function iframeAttachment({ frameUrl, document, timeout }) {
  const origin = new URL(frameUrl).origin;
  return () => new Promise((resolve, reject) => {
    // A `close` the frame asked for (hide) is not the person cancelling. The event is queued, so the
    // mark lasts until it arrives: Firefox runs it before the frame's next message (`connected`).
    let dialog = createDialog('devicebasedauth.org', { document, id: 'fk-dba-frame', onClose: () => { if (handlers.hiding) handlers.hiding = false; else handlers.onClose?.(); } });
    const note = element('p', 'Approvals, keys and credentials stay on devicebasedauth.org. This app only receives service responses.', { className: 'fk-connect-note' }, document);
    // `origin`, not `no-referrer`: the frame learns only the origin it already gets from the
    // handshake, and browsers that honour no-referrer here (Firefox 157+) mask
    // location.ancestorOrigins to "null", which the frame must refuse (DBA spec/frame.md §2).
    const iframe = element('iframe', null, { title: 'devicebasedauth.org', src: frameUrl, referrerpolicy: 'origin', className: 'fk-dba-frame' }, document);
    iframe.style.height = '0px';
    const handlers = {};
    dialog.body.append(note, iframe);
    const timer = setTimeout(() => { remove(); reject(new ServiceError('unavailable', 'devicebasedauth.org did not load. Check your connection and try again.', { service: 'dba' })); }, timeout);
    function remove() { clearTimeout(timer); dialog?.destroy(); dialog = null; }
    iframe.addEventListener('load', () => {
      clearTimeout(timer);
      const channel = new MessageChannel();
      // An exact target origin: the port reaches only devicebasedauth.org (or the configured loopback frame).
      iframe.contentWindow.postMessage({ dba: 'frame', v: FRAME_VERSION }, origin, [channel.port2]);
      resolve({ port: channel.port1, handlers,
        // Inline display keeps the frame visible under the kit's empty-element rule.
        show(height) { iframe.style.display = 'block'; iframe.style.width = '100%'; iframe.style.height = `${Math.max(160, Math.min(900, Number(height) || 0))}px`; dialog?.open(); },
        hide() { if (dialog?.dialog.open) { handlers.hiding = true; dialog.dialog.close(); } },
        remove });
    }, { once: true });
  });
}

export function createDbaFrame({ frameUrl, document = globalThis.document, location = globalThis.location, timeout = 15000, attach } = {}) {
  const attachFrame = attach ?? iframeAttachment({ frameUrl, document, timeout });
  let session = null, starting = null, chain = Promise.resolve(), waiter = null, status = null;
  const open = new Map();
  let streams = 0;
  function fail(error) {
    for (const [id, entry] of open) finishRequest(id, error);
    waiter?.reject(error); waiter = null;
  }
  function finishRequest(id, error) {
    const entry = open.get(id); if (!entry) return;
    open.delete(id); if (entry.stream) streams--;
    entry.signal?.removeEventListener('abort', entry.onAbort);
    if (!error) { try { entry.controller?.close(); } catch {} return; }
    if (!entry.head) entry.reject(error); else { try { entry.controller.error(error); } catch {} }
  }
  function receive(event) {
    const data = event.data;
    if (!plain(data) || typeof data.type !== 'string') return;
    if (data.type === 'chunk') {
      const entry = open.get(data.id);
      const limit = entry?.stream ? FRAME_LIMITS.chunk : FRAME_LIMITS.buffered;
      if (!entry?.head || !(data.bytes instanceof Uint8Array) || data.bytes.byteLength > limit || (!entry.stream && (entry.received += data.bytes.byteLength) > FRAME_LIMITS.buffered)) { if (entry) { session.port.postMessage({ type: 'abort', id: data.id }); finishRequest(data.id, frameError('response_too_large')); } return; }
      try { entry.controller.enqueue(data.bytes); } catch {}
      return;
    }
    if (size(data) > FRAME_LIMITS.control) {
      // Never leave a caller waiting on a reply that was too large to read.
      if (data.type === 'head' && open.has(data.id)) finishRequest(data.id, frameError('limit_exceeded'));
      else if (waiter) { waiter.reject(frameError('limit_exceeded')); waiter = null; }
      return;
    }
    switch (data.type) {
      case 'ready': session.onReady?.(data); return;
      case 'status': status = cleanStatus(data, status); settle('status', status); return;
      // `connected` has no `shared_origin`; keep the value the frame reported before.
      case 'connected': status = cleanStatus({ ...data, state: 'active' }, status); settle('connected', status); return;
      case 'show': session.show(data.height); return;
      case 'hide': session.hide(); return;
      case 'head': {
        const entry = open.get(data.id);
        if (!entry || entry.head || !Number.isInteger(data.status) || data.status < 100 || data.status > 599) return;
        const headers = new Headers();
        if (plain(data.headers)) for (const [name, value] of Object.entries(data.headers).slice(0, 32)) if (typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(name)) headers.set(name, value.slice(0, 1024));
        entry.head = true;
        entry.resolve({ status: data.status, ok: data.status < 400, headers, body: entry.body });
        return;
      }
      case 'end': if (open.get(data.id)?.head) finishRequest(data.id); return;
      // Release 1.4: the request is held by a gate on devicebasedauth.org and can be resumed later by its gate request id.
      case 'pending': {
        const entry = open.get(data.id);
        if (!entry || entry.head) return;
        const gate = cleanGate({ ...data, state: 'waiting' });
        const error = gate ? new ServiceError('gate_pending', 'This request is waiting for approval on devicebasedauth.org.', { service: 'dba' }) : frameError('frame');
        if (gate) error.gate = gate;
        finishRequest(data.id, error);
        return;
      }
      // Release 1.4 replies to gate_status and cancel_gate.
      case 'gate_status': { const gate = cleanGate({ ...data, state: FROM_FRAME[data.status] ?? 'expired' }); if (gate) settle('gate', gate); return; }
      case 'gate_cancelled': { const gate = cleanGate({ ...data, state: data.withdrawn === true ? 'cancelled' : 'expired' }); if (gate) settle('gate', gate); return; }
      case 'error': {
        const error = frameError(data.code);
        if (data.id !== undefined) finishRequest(data.id, error);
        else if (waiter) { waiter.reject(error); waiter = null; }
        if (data.code === 'revoked' || data.code === 'not_connected') status = cleanStatus({ state: data.code === 'revoked' ? 'revoked' : 'none' }, status);
        return;
      }
    }
  }
  // Unsolicited status messages (gate transitions, `pending` before consent, after disconnect) only settle a waiter that accepts them.
  function settle(type, value) { if (waiter?.types.includes(type) && (!waiter.accept || waiter.accept(value))) { waiter.resolve(value); waiter = null; } }
  async function start() {
    if (session) return session;
    return starting ??= (async () => {
      const attached = await attachFrame();
      const current = { ...attached };
      session = current;
      attached.handlers && (attached.handlers.onClose = () => { if (waiter?.types.includes('connected')) { waiter.reject(frameError('consent_declined')); waiter = null; } });
      current.port.onmessage = receive;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new ServiceError('unavailable', 'devicebasedauth.org did not answer. Check your connection and try again.', { service: 'dba' })), timeout);
        current.onReady = data => {
          clearTimeout(timer); current.onReady = null;
          if (data.v !== FRAME_VERSION || data.embedder !== location.origin) reject(new ServiceError('frame', 'devicebasedauth.org answered for a different app or protocol.', { service: 'dba' }));
          else { current.release = String(data.release ?? '').slice(0, 32); current.storage = data.storage === 'session' ? 'session' : 'persistent'; resolve(); }
        };
        current.port.postMessage({ type: 'hello' });
      }).catch(error => { destroy(); throw error; });
      return current;
    })().finally(() => { starting = null; });
  }
  function control(message, types, accept) {
    const run = async () => {
      const current = await start();
      return new Promise((resolve, reject) => { waiter = { types, accept, resolve, reject }; current.port.postMessage(message); });
    };
    const result = chain.then(run, run); chain = result.catch(() => {}); return result;
  }
  function gateControl(type, gateRequest) {
    if (typeof gateRequest !== 'string' || !GATE_ID.test(gateRequest)) return Promise.reject(frameError('gate_unknown'));
    if (!session || !REQUEST_STATES.includes(status?.state)) return Promise.reject(frameError('not_connected'));
    return control({ type, gate_request: gateRequest }, ['gate'], value => value.gateRequest === gateRequest);
  }
  async function send(kind, { method, url, headers = {}, body, stream = false, durable = false, signal }, gateRequest) {
    signal?.throwIfAborted();
    if (!session || !REQUEST_STATES.includes(status?.state)) throw frameError('not_connected');
    if (open.size >= FRAME_LIMITS.requests || (stream && streams >= FRAME_LIMITS.streams)) throw frameError('limit_exceeded');
    // Strings, or bytes for raw uploads (HashBin content); the frame accepts at most 1 MiB.
    if (body instanceof ArrayBuffer) body = new Uint8Array(body);
    const length = typeof body === 'string' ? new TextEncoder().encode(body).length : body instanceof Uint8Array ? body.byteLength : body === undefined ? 0 : Infinity;
    if (length > FRAME_LIMITS.body || (body !== undefined && method === 'GET')) throw frameError('limit_exceeded');
    let id; do id = randomId(); while (open.has(id) || !ID.test(id));
    const port = session.port;
    const request = { method, url, headers, ...(body !== undefined ? { body } : {}) };
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, stream, signal, head: false, received: 0 };
      entry.body = new ReadableStream({ start(controller) { entry.controller = controller; }, cancel() { if (open.has(id)) { port.postMessage({ type: 'abort', id }); finishRequest(id); } } });
      entry.onAbort = () => { port.postMessage({ type: 'abort', id }); finishRequest(id, signal.reason ?? frameError('aborted')); };
      open.set(id, entry); if (stream) streams++;
      signal?.addEventListener('abort', entry.onAbort, { once: true });
      port.postMessage(kind === 'resume' ? { type: 'resume', id, gate_request: gateRequest, request } : { type: 'request', id, ...request, ...(stream ? { stream: true } : {}), ...(durable && !stream && durableRelease(session.release) ? { durable: true } : {}) });
    });
  }
  function destroy() {
    fail(new ServiceError('aborted', 'The connection was closed.', { service: 'dba' }));
    try { session?.port.close(); } catch {}
    session?.remove?.(); session = null; status = null;
  }
  return Object.freeze({
    get created() { return Boolean(session || starting); },
    get release() { return session?.release ?? null; },
    get storage() { return session?.storage ?? null; },
    /** True once a frame that keeps durable gate requests (release 1.4+) is attached. */
    get durable() { return durableRelease(session?.release); },
    /** Audiences the current credential names; null before any status. The owner may grant fewer than asked. */
    get audiences() { return REQUEST_STATES.includes(status?.state) ? [...status.audiences] : null; },
    /** The resources the approved grant for `audience` names; null before any status, [] for the whole account. */
    resources(audience) {
      if (!REQUEST_STATES.includes(status?.state)) return null;
      const grant = status.grants.find(g => g.audience === audience);
      return grant ? [...grant.resources] : null;
    },
    /** Never creates a frame: without a session the state is `none`. */
    async status() { if (!session) return cleanStatus({ state: 'none' }); return control({ type: 'status' }, ['status']); },
    connectManifest(manifest) { return control({ type: 'connect', manifest }, ['connected']); },
    connect(grants, label) { return control({ type: 'connect', grants, ...(label ? { label: String(label).slice(0, FRAME_LIMITS.label) } : {}) }, ['connected']); },
    /** `durable: true` (release 1.4+, ignored before): a gate that holds the request answers `pending` instead of waiting. */
    request(options) { return send('request', options); },
    /**
     * Release 1.4: re-sends a request a gate held. The frame checks it is the same request; still undecided, it rejects
     * with `gate_pending` (and `error.gate`) without sending, and once spent the frame no longer knows it.
     */
    resume({ gateRequest, ...options }) {
      if (typeof gateRequest !== 'string' || !GATE_ID.test(gateRequest)) return Promise.reject(frameError('gate_unknown'));
      return send('resume', { ...options, stream: false }, gateRequest);
    },
    /** Release 1.4: the current state of a gate request this app made. */
    async gateStatus(gateRequest) { return gateControl('gate_status', gateRequest); },
    /** Release 1.4: withdraws a gate request this app made; `cancelled`, or `expired` if it had already settled or ended. */
    async cancelGate(gateRequest) { return gateControl('cancel_gate', gateRequest); },
    disconnect() {
      if (!session) return;
      session.port.postMessage({ type: 'disconnect' });
      fail(frameError('aborted')); status = cleanStatus({ state: 'none' }, status);
    },
    /** Resolves once the frame reports the device revoked; declining rejects with `consent_declined`. */
    async forget() { await control({ type: 'forget' }, ['status'], value => value.state === 'revoked'); return status; },
    destroy,
  });
}
