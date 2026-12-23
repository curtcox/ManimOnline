import { isPlainObject } from '../core/validate.js';
import { iframeAttachment } from './dba-iframe.js';
import {
  FRAME_LIMITS, FRAME_VERSION, FROM_FRAME, GATE_ID, REQUEST_STATES, audiencesByPrefix, cleanGate, cleanStatus, durableRelease, frameError, size,
} from './dba-protocol.js';
import { createRequestTable, requestBody } from './dba-requests.js';
import { ServiceError } from './errors.js';
import { strictMessage } from './strict.js';

export { FRAME_LIMITS, FRAME_VERSION, GATE_ID, GATE_STATES, REQUEST_STATES, cleanGate, durableRelease, frameError } from './dba-protocol.js';

/**
 * A page that pins one frame release can ask for more checks. All are off by default.
 * - `release`: the exact release the frame must report.
 * - `validateConnection(message)`: the page's own check of the whole `connected` message, with every grant limit and
 *   requirement the person approved; anything but `true` refuses the connection.
 * - `strict`: a message outside the protocol closes the connection and rejects everything waiting.
 * - `maxResponse`: the largest buffered response, at most the frame's own 4 MiB.
 */
export function createDbaFrame({ frameUrl, sites, document = globalThis.document, location = globalThis.location, timeout = 15000, attach,
  release, validateConnection, strict = false, maxResponse = FRAME_LIMITS.buffered } = {}) {
  if (!Number.isSafeInteger(maxResponse) || maxResponse < 1 || maxResponse > FRAME_LIMITS.buffered) {
    throw new ServiceError('config', 'Invalid frame response limit.', { service: 'dba' });
  }
  const attachFrame = attach ?? iframeAttachment({ frameUrl, document, timeout });
  const byPrefix = audiencesByPrefix(sites);
  const { host } = new URL(frameUrl), dbaError = code => frameError(code, host);
  const ownError = (code, message) => new ServiceError(code, message, { service: 'dba' });
  const requests = createRequestTable({ maxResponse, dbaError });
  let session = null, starting = null, chain = Promise.resolve(), waiter = null, status = null;
  const isConnected = () => Boolean(session) && REQUEST_STATES.includes(status?.state);

  /* One control message at a time waits for the frame's reply */
  function rejectWaiter(error) {
    waiter?.reject(error);
    waiter = null;
  }
  // Unsolicited status messages (gate transitions, `pending` before consent, after disconnect) only settle a waiter that accepts them.
  function settle(type, value) {
    if (!waiter?.types.includes(type) || (waiter.accept && !waiter.accept(value))) return;
    waiter.resolve(value);
    waiter = null;
  }
  function fail(error) {
    for (const id of requests.ids()) requests.finish(id, error);
    rejectWaiter(error);
  }
  /** Ends the connection: everything waiting is rejected and the frame is removed. */
  function refuse() {
    try {
      session?.port.postMessage({ type: 'disconnect' });
    } catch { /* The port is already closed. */ }
    session?.onEnd?.(dbaError('frame'));
    fail(dbaError('frame'));
    destroy();
  }

  /** What to do with each message the frame sends. */
  const receivers = {
    ready: data => session.onReady?.(data),
    status(data) {
      status = cleanStatus(data, status, byPrefix);
      settle('status', status);
    },
    // `connected` has no `shared_origin`; keep the value the frame reported before.
    connected(data) {
      if (validateConnection && validateConnection(data) !== true) {
        refuse();
        return;
      }
      status = cleanStatus({ ...data, state: 'active' }, status, byPrefix);
      settle('connected', status);
    },
    show: data => session.show(data.height),
    hide: () => session.hide(),
    head: requests.head,
    end(data) {
      if (requests.get(data.id)?.head) requests.finish(data.id);
    },
    // Release 1.4: the request is held by a gate on devicebasedauth.org and can be resumed later by its gate request id.
    pending(data) {
      const entry = requests.get(data.id);
      if (!entry || entry.head) return;
      const gate = cleanGate({ ...data, state: 'waiting' });
      const error = gate ? ownError('gate_pending', `This request is waiting for approval on ${host}.`) : dbaError('frame');
      if (gate) error.gate = gate;
      requests.finish(data.id, error);
    },
    // Release 1.4 replies to gate_status and cancel_gate.
    gate_status: data => settleGate(data, FROM_FRAME[data.status] ?? 'expired'),
    gate_cancelled: data => settleGate(data, data.withdrawn === true ? 'cancelled' : 'expired'),
    error({ id, code }) {
      const error = dbaError(code);
      if (id !== undefined) requests.finish(id, error);
      else rejectWaiter(error);
      if (code === 'revoked') status = cleanStatus({ state: 'revoked' }, status, byPrefix);
      if (code === 'not_connected') status = cleanStatus({ state: 'none' }, status, byPrefix);
    },
  };
  function settleGate(data, state) {
    const gate = cleanGate({ ...data, state });
    if (gate) settle('gate', gate);
  }
  function receive({ data }) {
    if (strict && !strictMessage(data, { ready: session?.ready === true, entry: requests.get, maxResponse })) {
      refuse();
      return;
    }
    if (!isPlainObject(data) || typeof data.type !== 'string') return;
    if (data.type === 'chunk') {
      requests.chunk(data, session.port);
      return;
    }
    if (size(data) > FRAME_LIMITS.control) {
      // Never leave a caller waiting on a reply that was too large to read.
      if (data.type === 'head' && requests.get(data.id)) requests.finish(data.id, dbaError('limit_exceeded'));
      else rejectWaiter(dbaError('limit_exceeded'));
      return;
    }
    if (Object.hasOwn(receivers, data.type)) receivers[data.type](data);
  }

  /* The session: one attached frame that has answered the handshake */
  function handshake(current) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(ownError('unavailable', `${host} did not answer. Check your connection and try again.`)), timeout);
      current.onReady = data => {
        clearTimeout(timer);
        current.onReady = null;
        if (data.v !== FRAME_VERSION || data.embedder !== location.origin || (release !== undefined && data.release !== release)) {
          reject(ownError('frame', `${host} answered for a different app or protocol.`));
          return;
        }
        current.release = String(data.release ?? '').slice(0, 32);
        current.storage = data.storage === 'session' ? 'session' : 'persistent';
        current.ready = true;
        resolve(current);
      };
      current.onEnd = error => {
        clearTimeout(timer);
        reject(error);
      };
      current.port.onmessageerror = () => {
        if (strict) refuse();
      };
      current.port.postMessage({ type: 'hello' });
    });
  }
  async function begin() {
    const attached = await attachFrame(), current = { ...attached };
    session = current;
    if (attached.handlers) attached.handlers.onClose = () => {
      if (waiter?.types.includes('connected')) rejectWaiter(dbaError('consent_declined'));
    };
    current.port.onmessage = receive;
    try {
      return await handshake(current);
    } catch (error) {
      destroy();
      throw error;
    }
  }
  async function start() {
    if (session) return session;
    starting ??= begin().finally(() => {
      starting = null;
    });
    return starting;
  }
  function control(message, types, accept) {
    const run = async () => {
      const { port } = await start();
      return new Promise((resolve, reject) => {
        waiter = { types, accept, resolve, reject };
        port.postMessage(message);
      });
    };
    const result = chain.then(run, run);
    chain = result.catch(() => {});
    return result;
  }
  const isGate = value => typeof value === 'string' && GATE_ID.test(value);
  async function gateControl(type, gateRequest) {
    if (!isGate(gateRequest)) throw dbaError('gate_unknown');
    if (!isConnected()) throw dbaError('not_connected');
    return control({ type, gate_request: gateRequest }, ['gate'], value => value.gateRequest === gateRequest);
  }
  /** `describe(id, request)` is the message that asks the frame for it. */
  async function send({ method, url, headers = {}, body, stream = false, signal }, describe) {
    signal?.throwIfAborted();
    if (!isConnected()) throw dbaError('not_connected');
    const { fits, value } = requestBody(body, method);
    if (requests.isFull(stream) || !fits) throw dbaError('limit_exceeded');
    const request = { method, url, headers, ...(value !== undefined ? { body: value } : {}) };
    return requests.send({ port: session.port, stream, signal, message: id => describe(id, request) });
  }
  function destroy() {
    const closed = ownError('aborted', 'The connection was closed.');
    session?.onEnd?.(closed);
    fail(closed);
    try {
      session?.port.close();
    } catch { /* The port is already closed. */ }
    session?.remove?.();
    session = null;
    status = null;
  }
  return Object.freeze({
    /** The configured frame's host, for text that names it. */
    host,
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
      const grant = status.grants.find(item => item.audience === audience);
      return grant ? [...grant.resources] : null;
    },
    /** Never creates a frame: without a session the state is `none`. */
    status: async () => session ? control({ type: 'status' }, ['status']) : cleanStatus({ state: 'none' }, null, byPrefix),
    connectManifest: manifest => control({ type: 'connect', manifest }, ['connected']),
    connect(grants, label) {
      const named = label ? { label: String(label).slice(0, FRAME_LIMITS.label) } : {};
      return control({ type: 'connect', grants, ...named }, ['connected']);
    },
    /** `durable: true` (release 1.4+, ignored before): a gate that holds the request answers `pending` instead of waiting. */
    request({ durable = false, ...options }) {
      const { stream = false } = options, flags = stream ? { stream: true } : durable && durableRelease(session?.release) ? { durable: true } : {};
      return send(options, (id, request) => ({ type: 'request', id, ...request, ...flags }));
    },
    /**
     * Release 1.4: re-sends a request a gate held. The frame checks it is the same request; still undecided, it rejects
     * with `gate_pending` (and `error.gate`) without sending, and once spent the frame no longer knows it.
     */
    async resume({ gateRequest, ...options }) {
      if (!isGate(gateRequest)) throw dbaError('gate_unknown');
      return send({ ...options, stream: false }, (id, request) => ({ type: 'resume', id, gate_request: gateRequest, request }));
    },
    /** Release 1.4: the current state of a gate request this app made. */
    gateStatus: gateRequest => gateControl('gate_status', gateRequest),
    /** Release 1.4: withdraws a gate request this app made; `cancelled`, or `expired` if it had already settled or ended. */
    cancelGate: gateRequest => gateControl('cancel_gate', gateRequest),
    disconnect() {
      if (!session) return;
      for (const id of requests.ids()) session.port.postMessage({ type: 'abort', id });
      session.port.postMessage({ type: 'disconnect' });
      fail(dbaError('aborted'));
      status = cleanStatus({ state: 'none' }, status, byPrefix);
    },
    /** Resolves once the frame reports the device revoked; declining rejects with `consent_declined`. */
    async forget() {
      await control({ type: 'forget' }, ['status'], value => value.state === 'revoked');
      return status;
    },
    destroy,
  });
}
