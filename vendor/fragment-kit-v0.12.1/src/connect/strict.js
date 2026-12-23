import { isPlainObject } from '../core/validate.js';

/** Opt-in checks for `createDbaFrame({ strict: true })`: one message outside the protocol closes the connection. */
const SHOW_REASONS = Object.freeze(['consent', 'enroll', 'approve', 'gate', 'confirm_forget']);
/** Response headers that could carry a credential. The frame never sends them; a page must never see them. */
const SECRET_HEADERS = Object.freeze(['authorization', 'dpop', 'dba-confirmation', 'set-cookie']);
const OTHER = Object.freeze(['hide', 'status', 'pending', 'gate_status', 'gate_cancelled', 'error']);

/**
 * Is `data` a message the frame may send now? `ready` says the handshake finished, `entry(id)` finds an open
 * request (a late reply to an aborted one has none, and is ignored) and `maxResponse` bounds one buffered response.
 */
export function strictMessage(data, { ready, entry, maxResponse, now = Date.now() }) {
  if (!isPlainObject(data) || typeof data.type !== 'string') return false;
  if (data.type === 'ready') return !ready;
  if (!ready) return false;
  if (OTHER.includes(data.type)) return true;
  if (data.type === 'show') return SHOW_REASONS.includes(data.reason) && Number.isFinite(data.height) && data.height >= 0 && data.height <= 1600;
  if (data.type === 'connected')
    return Array.isArray(data.audiences) && Array.isArray(data.grants) && Number.isSafeInteger(data.expires_at) && data.expires_at * 1000 > now;
  if (!['head', 'chunk', 'end'].includes(data.type)) return false;
  const request = entry(data.id);
  if (!request) return true;
  if (data.type === 'end') return request.head;
  if (data.type === 'chunk')
    return request.head && data.bytes instanceof Uint8Array && (request.stream || request.received + data.bytes.byteLength <= maxResponse);
  if (request.head || !Number.isInteger(data.status) || data.status < 200 || data.status > 599 || !isPlainObject(data.headers)) return false;
  const headers = Object.entries(data.headers);
  return headers.length <= 32 && headers.every(([name, value]) => typeof value === 'string' && !SECRET_HEADERS.includes(name.toLowerCase()) &&
    (request.stream || name.toLowerCase() !== 'content-length' || Number(value) <= maxResponse));
}
