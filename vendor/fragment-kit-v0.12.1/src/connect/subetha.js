import { ServiceError } from './errors.js';
import { createNames } from './names.js';
import { costOf, ndjson, usd, linkPage } from './transport.js';
import { clipText, createServiceCalls, invalidInput } from './service.js';
import { ID, isPlainObject } from '../core/validate.js';
import { KIB } from '../core/limits.js';

const SERVICE = 'subetha';
export const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
/** subetha's envelope limits are UTF-8 bytes; received text is bounded separately. */
export const MESSAGE_LIMITS = Object.freeze({ title: 256, message: 4096, tag: 64, tags: 16, filterTags: 32, received: 64 * KIB });
const SEEN_KEY = 'services:subetha:seen';
// A topic subetha has not seen yet (no publish, no push registration) cannot be streamed; look again this often.
export const MISSING_TOPIC_RETRY = 60 * 1000;
// The live stream starts this far before catch-up began, so nothing published in between is missed (duplicates are dropped).
const OVERLAP_SECONDS = 5;
const bad = invalidInput(SERVICE);
const byteLength = value => new TextEncoder().encode(value).length;
const missing = error => error instanceof ServiceError && error.code === 'not_found';
/**
 * The part of a topic's policy an app may set with `topics:setup` (subetha docs/static-web-apps.md):
 * kit name → [subetha field, kind]. Money is USD in the kit and integer micro-dollars at subetha.
 */
export const TOPIC_POLICY_FIELDS = Object.freeze({
  publicRead: ['public_read', 'boolean'], retentionSeconds: ['retention_s', 'count'],
  dailyCap: ['daily_cap_micros', 'usd'], monthlyCap: ['monthly_cap_micros', 'usd'], maxCostPerMessage: ['max_cost_per_message_micros', 'usd'],
  ratePerMinute: ['rate_per_min', 'positive'], burst: ['burst', 'positive'],
});
function policyBody(value) {
  if (!isPlainObject(value) || Object.keys(value).some(k => !Object.hasOwn(TOPIC_POLICY_FIELDS, k)))
    bad(`topic policy (only ${Object.keys(TOPIC_POLICY_FIELDS).join(', ')})`);
  const body = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    const [field, kind] = TOPIC_POLICY_FIELDS[k];
    if (kind === 'boolean') {
      if (typeof v !== 'boolean') bad(k);
      body[field] = v;
    } else if (kind === 'usd') {
      const n = Math.round(v * 1e6);
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || !Number.isSafeInteger(n) || Math.abs(v * 1e6 - n) > 1e-6) bad(k);
      body[field] = n;
    } else {
      if (!Number.isSafeInteger(v) || v < (kind === 'positive' ? 1 : 0)) bad(k);
      body[field] = v;
    }
  }
  return body;
}
/** What the app may see of a topic's policy, in kit names (null when unset). */
function policyView(policy) {
  const p = isPlainObject(policy) ? policy : {};
  const out = {};
  for (const [k, [field, kind]] of Object.entries(TOPIC_POLICY_FIELDS)) {
    const v = p[field];
    out[k] = kind === 'boolean'
      ? v === true
      : kind === 'usd' ? (Number.isSafeInteger(v) && v >= 0 ? usd(v) : null) : (Number.isSafeInteger(v) && v >= 0 ? v : null);
  }
  return Object.freeze(out);
}
const sleep = (ms, signal) => new Promise(resolve => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    resolve();
  }, { once: true });
});
const isTag = tag => typeof tag === 'string' && tag.trim() !== '' && byteLength(tag) <= MESSAGE_LIMITS.tag && !tag.includes(',');
const isTagList = (value, max) => Array.isArray(value) && value.length <= max && value.every(isTag);

export function createSubetha({ transport, paid, config, storage, now = () => Date.now(), retryMs = MISSING_TOPIC_RETRY }) {
  const names = createNames({ service: SERVICE, namespaces: config.namespaces, separator: '_', full: ID });
  const cost = result => costOf(result.headers, null) ?? usd(result.headers.get('x-cost-micros'));
  const { can, send: call } = createServiceCalls({ service: SERVICE, config, transport, paid, cost });
  let handle = null;
  // Live subscriptions waiting for a topic to exist; this app's own send to it wakes them at once.
  const waiting = new Map();
  function watch(list, wake) {
    for (const one of list) {
      if (!waiting.has(one)) waiting.set(one, new Set());
      waiting.get(one).add(wake);
    }
    return () => {
      for (const one of list) {
        waiting.get(one)?.delete(wake);
        if (!waiting.get(one)?.size) waiting.delete(one);
      }
    };
  }
  /** The linked account's handle names this app's topics (`@<handle>/<ns>_<name>`). Cached after the first success. */
  async function whoami(signal) {
    if (handle) return handle;
    const { json } = await call({ path: '/v1/whoami', signal });
    if (isPlainObject(json) && json.handle === null) {
      // Not cached: once the user chooses a handle on subetha.us, the next call succeeds.
      const error = new ServiceError('no_handle',
        `Your subetha account has no handle yet. Choose one on ${config.audience ?? 'subetha.us'}, then try again.`, { service: SERVICE });
      error.linkUrl = linkPage(SERVICE, { [SERVICE]: config });
      throw error;
    }
    if (!isPlainObject(json) || typeof json.handle !== 'string' || !HANDLE.test(json.handle))
      throw new ServiceError('invalid_response', 'subetha sent an invalid account handle.', { service: SERVICE });
    return handle = json.handle;
  }
  const topic = async (name, signal) => {
    const qualified = names.qualify(name);
    return `@${await whoami(signal)}/${qualified.full}`;
  };
  /** Forwarded messages keep their original topic; anything outside this app's namespaces is dropped. */
  function parseTopic(value) {
    if (typeof value !== 'string' || !handle || !value.startsWith(`@${handle}/`)) return null;
    return names.parse(value.slice(handle.length + 2));
  }
  function seen() {
    try {
      const value = JSON.parse(storage.getItem(SEEN_KEY) ?? '{}');
      return isPlainObject(value) ? value : {};
    } catch { return {}; }
  }
  function markSeen(full, id) {
    const value = seen();
    if (value[full] && value[full] >= id) return;
    value[full] = id;
    const entries = Object.entries(value).slice(-256);
    try {
      storage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {}
  }
  /**
   * Messages are untrusted text: only id, topic, time, title, body, priority and tags survive, all bounded.
   * An end-to-end encrypted message (`enc`) is marked `encrypted` and its ciphertext is never shown as text.
   */
  function view(data) {
    if (!isPlainObject(data) || (data.event !== undefined && data.event !== 'message') || typeof data.id !== 'string' || !ID.test(data.id)) return null;
    const parsed = parseTopic(data.topic);
    if (!parsed) return null;
    const encrypted = data.enc !== undefined;
    const tags = Array.isArray(data.tags)
      ? data.tags.filter(tag => typeof tag === 'string' && tag.length <= MESSAGE_LIMITS.tag).slice(0, MESSAGE_LIMITS.tags)
      : [];
    return Object.freeze({ id: data.id, topic: parsed.name, time: Number.isSafeInteger(data.time) ? data.time : null,
      title: encrypted ? '' : clipText(data.title, MESSAGE_LIMITS.title) ?? '', message: encrypted ? '' : clipText(data.message, MESSAGE_LIMITS.received) ?? '',
      priority: Number.isInteger(data.priority) && data.priority >= 1 && data.priority <= 5 ? data.priority : 3, tags: Object.freeze(tags), encrypted,
      truncated: data.truncated === true });
  }
  function content(value) {
    if (!isPlainObject(value) || Object.keys(value).some(k => !['title', 'message', 'priority', 'tags'].includes(k))) bad('message');
    if (typeof value.message !== 'string' || !value.message.trim() || byteLength(value.message) > MESSAGE_LIMITS.message) bad('message text');
    if (value.title !== undefined && (typeof value.title !== 'string' || byteLength(value.title) > MESSAGE_LIMITS.title)) bad('message title');
    if (value.priority !== undefined && !(Number.isInteger(value.priority) && value.priority >= 1 && value.priority <= 5)) bad('message priority');
    if (value.tags !== undefined && !isTagList(value.tags, MESSAGE_LIMITS.tags)) bad('message tags');
    return {
      ...(value.title ? { title: value.title } : {}), message: value.message,
      ...(value.priority !== undefined ? { priority: value.priority } : {}), ...(value.tags?.length ? { tags: [...value.tags] } : {}),
    };
  }
  /** Stream and poll filters: all of `tags`, any of `tagsAny`, and priorities 1–5. */
  function filters({ tags, tagsAny, priority } = {}) {
    const list = (value, max, what) => {
      if (value === undefined) return undefined;
      if (!isTagList(value, max) || !value.length) bad(what);
      return value.join(',');
    };
    if (priority !== undefined
      && (!Array.isArray(priority) || !priority.length || priority.length > 5 || priority.some(p => !Number.isInteger(p) || p < 1 || p > 5)))
        bad('priority filter');
    return {
      tags: list(tags, MESSAGE_LIMITS.tags, 'tag filter'), tags_any: list(tagsAny, MESSAGE_LIMITS.filterTags, 'tag filter'),
      priority: priority?.join(','),
    };
  }
  async function topics(list, signal) {
    if (!Array.isArray(list) || !list.length || list.length > 16) bad('topic list');
    return Promise.all(list.map(name => topic(name, signal)));
  }
  function accept(data, onMessage) {
    const message = view(data);
    if (!message) return null;
    const full = data.topic;
    if (seen()[full] && seen()[full] >= message.id) return null;
    markSeen(full, message.id);
    onMessage?.(message);
    return message;
  }
  /**
   * One poll per topic, each from its own last-seen id: a shared `since` would replay (and charge for) the other
   * topics' backlogs. A topic subetha does not know yet answers 404, which means nothing has been sent there.
   */
  async function catchUp(full, { since: from, signal, query, onMessage }) {
    const messages = [], present = [];
    for (const one of full) {
      const start = from ?? seen()[one] ?? 'all';
      try {
        const response = await transport.send({ service: SERVICE, path: `/${one}/json`, query: { poll: 1, since: start, ...query }, signal, stream: true });
        present.push(one);
        for await (const data of ndjson(response, { service: SERVICE })) {
          const message = accept(data, onMessage);
          if (message) messages.push(message);
          if (messages.length >= 1000) break;
        }
      } catch (error) { if (!missing(error)) throw error; }
    }
    return { messages: messages.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), present };
  }
  function since(value) {
    if (value !== undefined && value !== null && value !== 'all' && (typeof value !== 'string' || !ID.test(value))) bad('since');
    return value ?? undefined;
  }
  return Object.freeze({
    names,
    whoami,
    topicFor: topic,
    /** The dry run is the quote: subetha's `x-cost-micros` there is the estimate, not a charge, so it is not recorded. */
    async quote(operation, name, value) {
      if (operation !== 'subetha.send') throw new ServiceError('invalid', 'Unknown subetha operation.', { service: SERVICE });
      can('publish');
      const body = { topic: await topic(name), ...content(value) };
      const { json } = await transport.send({ service: SERVICE, method: 'POST', path: '/', body, headers: { 'X-Dry-Run': '1' } });
      return paid.remember(operation, [name, value], usd(json?.price_microdollars) ?? usd(json?.estimate_usd_micros));
    },
    /**
     * This app's topic's policy (needs `subscribe`), or null when the topic does not exist yet.
     * Free. Only the fields `setPolicy` may change are returned.
     */
    async policy(name, { signal } = {}) {
      can('subscribe');
      const target = await topic(name, signal);
      try {
        const { json } = await call({ path: `/v1/topics/${target}`, signal });
        return policyView(json?.policy);
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    /**
     * Creates this app's topic or changes the part of its policy an app may set (needs `topics:setup`):
     * `{publicRead, retentionSeconds, dailyCap, monthlyCap, maxCostPerMessage, ratePerMinute, burst}`.
     * The fields it sends replace those fields; the rest of the policy stays as the account set it. Free.
     */
    async setPolicy(name, value, { signal } = {}) {
      can('topics:setup');
      const body = { policy: policyBody(value) };
      const target = await topic(name, signal);
      const { json } = await call({ method: 'PUT', path: `/v1/topics/${target}`, body, signal });
      return policyView(json?.policy);
    },
    send: paid.gated(async (name, value, { confirmedCost, signal, pending } = {}) => {
      can('publish');
      const body = content(value);
      const reservation = paid.reserve('subetha.send', [name, value], confirmedCost, { pending });
      let target;
      // One idempotency key per confirmed send: a retried request is answered as a duplicate, not charged again.
      const response = await paid.attempt(reservation, async () => {
        target = await topic(name, signal);
        return transport.send({
          service: SERVICE, method: 'POST', path: '/', body: { topic: target, ...body }, headers: { 'Idempotency-Key': reservation.key },
          signal, paid: reservation,
        });
      });
      reservation.settle(cost(response));
      for (const wake of [...(waiting.get(target) ?? [])]) wake();
      const id = response.headers.get('x-message-id') ?? response.json?.id;
      return Object.freeze({ id: typeof id === 'string' && ID.test(id) ? id : null, duplicate: response.headers.get('x-duplicate') === '1' });
    }),
    /**
     * Catches up each topic from its last seen message, then streams new ones (NDJSON over fetch through the frame).
     * Topics subetha has not seen yet are checked again every minute, or as soon as this app sends to one, and joined once they exist.
     * Resolves when `signal` aborts or the stream ends.
     */
    async subscribe(list, { since: from, signal, onMessage, ...filter } = {}) {
      can('subscribe');
      const full = await topics(list, signal);
      const query = filters(filter);
      let start = since(from);
      while (!signal?.aborted) {
        const began = Math.floor(now() / 1000) - OVERLAP_SECONDS;
        const { present } = await catchUp(full, { since: start, signal, query, onMessage });
        start = undefined;
        if (signal?.aborted) return;
        const controller = new AbortController();
        const stop = () => controller.abort();
        signal?.addEventListener('abort', stop, { once: true });
        const unwatch = watch(full.filter(one => !present.includes(one)), stop);
        if (!present.length) {
          try {
            await sleep(retryMs, controller.signal);
          } finally {
            unwatch();
            signal?.removeEventListener('abort', stop);
          }
          continue;
        }
        // While some topics are still unknown, restart the stream after a while so they can join.
        const timer = present.length < full.length ? setTimeout(stop, retryMs) : null;
        try {
          const response = await transport.send({
            service: SERVICE, path: `/${present.join(',')}/json`, query: { since: String(began), ...query }, signal: controller.signal,
            stream: true,
          });
          for await (const data of ndjson(response, { service: SERVICE })) accept(data, onMessage);
          if (!controller.signal.aborted) return;
        } catch (error) {
          if (signal?.aborted) return;
          if (!controller.signal.aborted && !missing(error)) throw error;
        } finally {
          clearTimeout(timer);
          unwatch();
          signal?.removeEventListener('abort', stop);
        }
      }
    },
    async poll(list, { since: from, signal, ...filter } = {}) {
      can('subscribe');
      const full = await topics(list, signal);
      return (await catchUp(full, { since: since(from), signal, query: filters(filter) })).messages;
    },
    /** Reads one message by id (`?id=`), for example a trimmed or encrypted push. Null when it expired or never existed. */
    async get(name, id, { signal } = {}) {
      can('subscribe');
      if (typeof id !== 'string' || !ID.test(id)) bad('message id');
      const full = await topic(name, signal);
      try {
        const response = await transport.send({ service: SERVICE, path: `/${full}/json`, query: { id }, signal, stream: true });
        for await (const data of ndjson(response, { service: SERVICE })) if (data?.id === id) {
          const message = view(data);
          if (message) {
            markSeen(full, message.id);
            return message;
          }
        }
      } catch (error) { if (!missing(error)) throw error; }
      return null;
    },
    /** Acks one message; `via` names where the user saw it (`webpush` from a notification). An expired message gives `{acked:false}`. */
    async ack(name, id, { via = 'http', signal } = {}) {
      can('subscribe');
      if (typeof id !== 'string' || !ID.test(id)) bad('message id');
      if (typeof via !== 'string' || !/^[a-z]{1,16}$/.test(via)) bad('ack source');
      try {
        await call({ method: 'POST', path: '/v1/ack', body: { topic: await topic(name, signal), id, via }, signal });
        return Object.freeze({ acked: true });
      } catch (error) {
        if (missing(error)) return Object.freeze({ acked: false });
        throw error;
      }
    },
  });
}
