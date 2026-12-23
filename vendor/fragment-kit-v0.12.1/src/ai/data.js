import { isSecureURL, isUnsafeKey, number, object } from '../core/validate.js';
import { MAX_BYTES } from '../core/bytes.js';
export { clone, object, keys, string, number, parseData, abort } from '../core/validate.js';
export function endpoint(value, { loopback = true } = {}) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !(loopback ? isSecureURL(url) : url.protocol === 'https:'))
    throw new Error('Use an HTTPS endpoint, or HTTP on localhost, without credentials or query.');
  return url;
}
export async function sha256(value) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
}
export function pointer(doc, path) {
  if (typeof path !== 'string' || !path.startsWith('/') || /~(?![01])/u.test(path)) throw new Error('Invalid edit path.');
  const parts = path.slice(1).split('/').map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (parts.some(p => !p || isUnsafeKey(p))) throw new Error('Unsafe edit path.');
  let parent = doc;
  for (const part of parts.slice(0, -1)) {
    if (!Object.hasOwn(object(parent), part)) throw new Error('Unknown edit path.');
    parent = parent[part];
  }
  const key = parts.at(-1);
  if (!Object.hasOwn(object(parent), key)) throw new Error('Unknown edit path.');
  return { parent, key, value: parent[key] };
}

export const byteLimit = value => number(value ?? MAX_BYTES, 'AI byte limit', { min:1, max:MAX_BYTES, integer:true });
