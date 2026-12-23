import { bytes as encode } from '../core/bytes.js';
import { HEADER_NAME, ID, isPlainObject } from '../core/validate.js';
import { FRAME_LIMITS } from './dba-protocol.js';

const MAX_HEADERS = 32, MAX_HEADER_CHARS = 1024;

function randomId() {
  const values = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(values, value => (value % 36).toString(36)).join('');
}
/** The response headers that are well formed, bounded; the rest are dropped. */
function cleanHeaders(value) {
  const headers = new Headers();
  if (!isPlainObject(value)) return headers;
  for (const [name, text] of Object.entries(value).slice(0, MAX_HEADERS)) {
    if (typeof text === 'string' && HEADER_NAME.test(name)) headers.set(name, text.slice(0, MAX_HEADER_CHARS));
  }
  return headers;
}
/** A stream may already be closed or cancelled by its reader, which is no problem here. */
function quietly(run) {
  try {
    run();
  } catch { /* Nobody is reading any more. */ }
}

/** Strings, or bytes for raw uploads (HashBin content); the frame accepts at most 1 MiB, and none on a GET. */
export function requestBody(body, method) {
  if (body === undefined) return { fits: true };
  const value = body instanceof ArrayBuffer ? new Uint8Array(body) : body;
  const length = typeof value === 'string' ? encode(value).length : value instanceof Uint8Array ? value.byteLength : Infinity;
  return { fits: length <= FRAME_LIMITS.body && method !== 'GET', value };
}

/** The requests one frame is working on: each settles once, and its response body is bounded as it arrives. */
export function createRequestTable({ maxResponse, dbaError }) {
  const open = new Map();
  let streams = 0;

  /** Ends a request: with an error it rejects, or breaks the body once the response has started. */
  function finish(id, error) {
    const entry = open.get(id);
    if (!entry) return;
    open.delete(id);
    if (entry.stream) streams--;
    entry.signal?.removeEventListener('abort', entry.onAbort);
    if (!error) quietly(() => entry.controller?.close());
    else if (!entry.head) entry.reject(error);
    else quietly(() => entry.controller.error(error));
  }
  return Object.freeze({
    get: id => open.get(id),
    ids: () => [...open.keys()],
    finish,
    isFull: stream => open.size >= FRAME_LIMITS.requests || (stream && streams >= FRAME_LIMITS.streams),
    /** Sends what `message(id)` returns through `port`, and resolves when the frame answers with a status. */
    send({ port, stream, signal, message }) {
      let id = randomId();
      while (open.has(id) || !ID.test(id)) id = randomId();
      const abort = error => {
        port.postMessage({ type: 'abort', id });
        finish(id, error);
      };
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, stream, signal, head: false, received: 0, onAbort: () => abort(signal.reason ?? dbaError('aborted')) };
        entry.body = new ReadableStream({
          start(controller) { entry.controller = controller; },
          cancel() {
            if (open.has(id)) abort();
          },
        });
        open.set(id, entry);
        if (stream) streams++;
        signal?.addEventListener('abort', entry.onAbort, { once: true });
        port.postMessage(message(id));
      });
    },
    head({ id, status, headers }) {
      const entry = open.get(id);
      if (!entry || entry.head || !Number.isInteger(status) || status < 100 || status > 599) return;
      entry.head = true;
      entry.resolve({ status, ok: status < 400, headers: cleanHeaders(headers), body: entry.body });
    },
    /** Adds a part of the body. One that is malformed or too large ends the request. */
    chunk({ id, bytes }, port) {
      const entry = open.get(id);
      if (!entry) return;
      const size = entry.head && bytes instanceof Uint8Array ? bytes.byteLength : Infinity;
      entry.received += size;
      if (entry.stream ? size > FRAME_LIMITS.chunk : entry.received > maxResponse) {
        port.postMessage({ type: 'abort', id });
        finish(id, dbaError('response_too_large'));
        return;
      }
      quietly(() => entry.controller.enqueue(bytes));
    },
  });
}
