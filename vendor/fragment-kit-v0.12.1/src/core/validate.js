// The one definition of the kit's checks on untrusted and configured data. Fix a rule here, never in a copy.
import { bounded, MAX_BYTES } from './bytes.js';

/** An id made by the kit or a service: 1–64 base64url characters. */
export const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** 32 bytes in base64url: a SHA-256 digest or a P-256 coordinate. */
export const BASE64URL_32 = /^[A-Za-z0-9_-]{43}$/;
/** An app slug or document type: lowercase words, starting with a letter or digit. */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** An HTTP header name, as the kit accepts them. */
export const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** A verb in app manifests and `#r1.` callbacks. */
export const VERB = /^[a-z][a-z0-9-]{0,31}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
/** A lowercase SHA-256 in hex. */
export const HEX_DIGEST = /^[0-9a-f]{64}$/;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A GitHub repository, `owner/name`. */
export const REPO = /^[\w.-]+\/[\w.-]+$/;
/** An app's storage prefix, with or without its `:`. */
export const STORAGE_PREFIX = /^[\w.-]+:?$/;
/** A `Content-Type` value: one printable ASCII line. */
export const CONTENT_TYPE = /^[\x21-\x7e][\x20-\x7e]{0,254}$/;
/** Request headers that carry credentials: never taken from configuration. */
export const CREDENTIAL_HEADER = /^(?:authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i;
const HIDDEN = /[\p{Cc}\p{Cf}]/gu; // control and format characters can disguise text
const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype'];
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** An object with no class: the only kind parsed JSON, configuration and messages may hold. */
export const isPlainObject = value => isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
export const isInteger = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
/** Text of `min`–`max` characters with no control characters except tab and newline. */
export const isPlainText = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max &&
  !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
export const removeHidden = value => value.replace(HIDDEN, '');
export const hasHidden = value => removeHidden(value) !== value;
/** Untrusted text as one bounded line, hidden characters replaced; empty when it is not text. */
export const cleanLine = (value, max) => typeof value === 'string' ? value.replace(HIDDEN, ' ').trim().slice(0, max) : '';
/** A UTC timestamp as `Date.prototype.toISOString` writes it (milliseconds optional), normalized; otherwise null. */
export function isoTime(value) {
  const ms = typeof value === 'string' && ISO_TIME.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}
/** Whether JSON-like data nests more than `max` levels deep. */
export function nestsDeeper(value, max, level = 0) {
  if (level > max) return true;
  return value !== null && typeof value === 'object' && Object.values(value).some(item => nestsDeeper(item, max, level + 1));
}

export const isLoopback = hostname => LOOPBACK.includes(hostname);
/** HTTPS, or HTTP on this computer. */
export const isSecureURL = url => url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname));
/**
 * The URL when `value` is written exactly as a secure base URL ending in `/`, or with `origin` as a bare
 * origin (one trailing `/` allowed); otherwise null. No credentials, query or fragment.
 */
export function exactURL(value, { origin = false } = {}) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (!isSecureURL(url) || url.username || url.password || url.search || url.hash) return null;
  const exact = origin ? [url.origin, url.origin + '/'].includes(value) : url.href === value && url.pathname.endsWith('/');
  return exact ? url : null;
}

/** Whether `value` is written exactly as a secure origin: no path, not even `/`. */
export const isExactOrigin = value => typeof value === 'string' && URL.canParse(value) && new URL(value).origin === value && isSecureURL(new URL(value));

/**
 * `fail(text, field)` must throw; `field` is given for a missing or wrong one. The value is a plain object with only `allowed` fields and every `required` one.
 */
export function checkFields(value, { allowed, required = [] }, label, fail) {
  if (!isPlainObject(value)) fail(`${label} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${label} has an unknown field ${JSON.stringify(key.slice(0, 64))}`);
  for (const key of required) if (!Object.hasOwn(value, key)) fail(`${label} is missing ${key}`, key);
  return value;
}
/**
 * Checks `value` against a shape declared as data: `{ field: { required, test, says } }`. `test` returns whether
 * the field's value is allowed and `says` finishes the sentence "<label>.<field> …" when it is not.
 */
export function checkShape(value, shape, label, fail) {
  const names = Object.keys(shape);
  checkFields(value, { allowed: names, required: names.filter(name => shape[name].required) }, label, fail);
  for (const name of names) {
    const { required, test, says } = shape[name];
    if (value[name] === undefined && !required) continue;
    if (test && !test(value[name])) fail(`${label}.${name} ${says}`, name);
  }
  return value;
}

/** The longest of `bases` that `href` is at or under, or undefined. */
export function deploymentBase(bases, href) {
  if (!URL.canParse(href)) return undefined;
  const here = new URL(href);
  return [...bases].sort((a, b) => b.length - a.length).find(base => {
    const { origin, pathname } = new URL(base);
    return here.origin === origin && here.pathname.startsWith(pathname);
  });
}

export function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

// Checks that throw a plain Error, for data the kit parses itself.
export const clone = value => JSON.parse(JSON.stringify(value));
export function object(value, label = 'object') {
  if (!isPlainObject(value)) throw new Error(`Expected ${label}.`);
  return value;
}
export function keys(value, allowed, label = 'object') {
  object(value, label);
  if (Object.keys(value).some(key => !allowed.includes(key) || isUnsafeKey(key))) throw new Error(`Unknown ${label} field.`);
  return value;
}
/** Names that reach an object's prototype. */
export const isUnsafeKey = key => UNSAFE_KEYS.includes(key);
export function string(value, label, max = 65536) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Expected ${label}.`);
  return bounded(value, max);
}
export function number(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) throw new Error(`Invalid ${label}.`);
  return value;
}
export function parseData(value, max = MAX_BYTES) {
  return JSON.parse(bounded(typeof value === 'string' ? value : JSON.stringify(value), max));
}
export function abort(signal) {
  signal?.throwIfAborted();
}
