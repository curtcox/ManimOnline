import { json, authorize, allows, matches } from './common.js';

// A valid uncompressed P-256 point shape (0x04 + 64 bytes) for the fake VAPID key.
const VAPID = btoa(String.fromCharCode(4, ...Array.from({ length: 64 }, (_, i) => i + 1))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const TOPIC = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}$/;
const WEBPUSH_MAX_PAYLOAD = 3800;
const encoder = new TextEncoder();

/**
 * Fake subetha.us main: publish (J8 dry runs, idempotency), NDJSON subscribe/poll with read by id and tag filters,
 * ack, and Web Push for DBA devices (one-request registration, whole-envelope payloads with ack_url). Test fixture only.
 */
export function createFakeSubetha({ handle = 'alice', prices = { publish: 500, whoami: 100, deliverPush: 6000, endpointDayNanos: 9200 } } = {}) {
  const messages = [], listeners = new Set(), endpoints = new Map(), subscriptions = [], deliveries = [], known = new Set(), idempotent = new Map();
  const account = { handle };
  const state = { account, messages, endpoints, subscriptions, deliveries, known, requests: [], acks: [], linked: true, vapid: VAPID, policies: new Map() };
  let sequence = 0, endpointSequence = 0;
  const nextId = () => String(++sequence).padStart(26, '0');
  const error = (status, code, extra = {}) => json({ error: code, http: status, message: code.replace(/_/g, ' '), ...extra }, status);
  // `@me/` resolves to the linked account's handle.
  const resources = grant => grant?.resources?.map(r => r.replace(/^@me\//, `@${account.handle}/`));
  /** subetha trims a push to fit: optional fields first, then the text; ciphertext is dropped, never cut. */
  function trim(stored, room) {
    let value = { ...stored };
    for (const field of ['click', 'icon', 'actions', 'attachment', 'tags', 'sig']) if (encoder.encode(JSON.stringify(value)).length > room) { delete value[field]; value.truncated = true; }
    if (encoder.encode(JSON.stringify(value)).length > room) { value = { ...value, ...(value.enc ? { message: undefined } : { message: value.message.slice(0, 2000) + '…' }), truncated: true }; }
    return value;
  }
  /** Store a message and fan it out, as the relay does. Tests may call it directly to simulate other senders. */
  function publish(topic, { title, message, priority, tags, enc, click, actions }) {
    known.add(topic);
    const stored = { id: nextId(), time: Math.floor(Date.now() / 1000), event: 'message', topic, ...(title ? { title } : {}), message, ...(priority ? { priority } : {}), ...(tags ? { tags } : {}), ...(enc ? { enc } : {}), ...(click ? { click } : {}), ...(actions ? { actions } : {}) };
    messages.push(stored);
    for (const listener of listeners) listener(stored);
    for (const sub of subscriptions.filter(s => s.topic === topic)) {
      const ack_url = `https://subetha.us/v1/hooks/webpush/ack?topic=${encodeURIComponent(topic)}&id=${stored.id}&t=${'a'.repeat(22)}`;
      deliveries.push({ endpoint: sub.endpoint_id, payload: JSON.stringify({ ...trim(stored, WEBPUSH_MAX_PAYLOAD - ack_url.length - 13), ack_url }) });
    }
    return stored;
  }
  const publicEndpoint = (id, value) => ({ id, kind: 'webpush', address: '(browser)', verified: true, created_at: value.created, owner_device: 'dba:fake', subscriptions: subscriptions.filter(s => s.endpoint_id === id).map(({ id: sid, topic }) => ({ id: sid, topic })),
    delivery_usd_micros_per_message: prices.deliverPush / 1000, endpoint_rent_usd_micros_per_day: prices.endpointDayNanos / 1000 });
  function matchesFilters(message, url) {
    const all = url.searchParams.get('tags')?.split(',') ?? [], any = url.searchParams.get('tags_any')?.split(',') ?? [], priority = url.searchParams.get('priority')?.split(',').map(Number);
    const tags = message.tags ?? [];
    return all.every(t => tags.includes(t)) && (!any.length || any.some(t => tags.includes(t))) && (!priority || priority.includes(message.priority ?? 3));
  }
  async function handle_(request, auth) {
    const url = new URL(request.url);
    state.requests.push({ method: request.method, path: url.pathname + url.search, idempotency: request.headers.get('idempotency-key') });
    if (url.pathname === '/v1/prices' && request.method === 'GET') return json({ version: 1, currency: 'USD', skus: { deliver_push: { price_nanos: { standard: prices.deliverPush } }, endpoint_day: { price_nanos: { standard: prices.endpointDayNanos } } } });
    const access = authorize(request, auth); if (access.error) return access.error;
    if (!state.linked) return error(403, 'forbidden', { code: 'account_not_linked', reason: 'account_not_linked', dba_account: 'acct_fake', links: { link: 'https://subetha.us/console/#tab=devices' } });
    const grant = access.grant('subetha.us'), scope = resources(grant);
    const can = (action, topic) => allows(grant, `subetha:${action}`) && (topic === undefined || matches(scope, topic));
    const dry = ['1', 'true', 'yes'].includes(request.headers.get('x-dry-run') ?? '') || url.searchParams.get('dry_run') === '1';
    // One api_request is charged; 403 without a publish, subscribe or notify action; null before a handle is chosen.
    if (url.pathname === '/v1/whoami' && request.method === 'GET') {
      if (!['publish', 'subscribe', 'notify'].some(a => allows(grant, `subetha:${a}`))) return error(403, 'forbidden');
      return json({ handle: account.handle }, 200, { 'x-cost-micros': String(prices.whoami) });
    }
    if (url.pathname === '/v1/dba/summary' && request.method === 'GET') {
      if (!allows(grant, 'subetha:account:read') || grant.resources) return error(403, 'forbidden');
      return json({ credential_spend_version: 1, site: 'subetha.us', handle: account.handle, status: 'active', balance_microdollars: 2_500_000, held_microdollars: 1000, spent_today_microdollars: 30, spent_month_microdollars: 900, caps: { daily_microdollars: 1_000_000, monthly_microdollars: null }, as_of: '2026-12-06T00:00:00.000Z', cost_microdollars: 3 }, 200, { 'x-cost-microdollars': '3', 'x-cost-micros': '3', 'x-balance-microdollars': '2500000' });
    }
    // Topic policy (subetha docs/static-web-apps.md): a device reads its topic's policy with subscribe,
    // and sets only the topics:setup fields with topics:setup, keeping the rest.
    const topicPath = /^\/v1\/topics\/(@[^/]+\/[^/]+)$/.exec(url.pathname);
    if (topicPath && request.method === 'GET') {
      if (!can('subscribe', topicPath[1])) return error(403, 'forbidden');
      return state.policies.has(topicPath[1]) ? json({ name: topicPath[1], owner: 'acct_fake', policy: state.policies.get(topicPath[1]), subscribers: {} }) : error(404, 'not_found');
    }
    if (topicPath && request.method === 'PUT') {
      if (!can('topics:setup', topicPath[1])) return error(403, 'forbidden');
      const asked = (await request.json()).policy ?? {};
      const setup = ['public_read', 'retention_s', 'daily_cap_micros', 'monthly_cap_micros', 'max_cost_per_message_micros', 'rate_per_min', 'burst'];
      if (Object.keys(asked).some(k => !setup.includes(k))) return error(403, 'forbidden');
      const existed = state.policies.has(topicPath[1]);
      const kept = Object.fromEntries(Object.entries(state.policies.get(topicPath[1]) ?? {}).filter(([k]) => !setup.includes(k)));
      state.policies.set(topicPath[1], { ...kept, ...asked }); known.add(topicPath[1]);
      return json({ name: topicPath[1], owner: 'acct_fake', policy: state.policies.get(topicPath[1]) }, existed ? 200 : 201);
    }
    if (url.pathname === '/v1/config' && request.method === 'GET') return json({ environment: 'fake', clerk_publishable_key: null, vapid_public_key: VAPID });
    if (url.pathname === '/' && request.method === 'POST') {
      const body = await request.json();
      if (!TOPIC.test(body.topic ?? '') || typeof body.message !== 'string' || encoder.encode(body.message).length > 4096 || encoder.encode(body.title ?? '').length > 256) return error(400, 'bad_request');
      if (!can('publish', body.topic)) return error(403, 'forbidden');
      // For a dry run, x-cost-micros is the estimate, not a charge.
      if (dry) return json({ dry_run: true, operation: 'publish', price_microdollars: prices.publish, estimate_usd_micros: prices.publish, plan: [], message: body }, 200, { 'x-cost-micros': String(prices.publish) });
      const key = request.headers.get('idempotency-key');
      if (key && idempotent.has(key)) { const prior = idempotent.get(key); return json(prior, 200, { 'x-cost-micros': '0', 'x-message-id': prior.id, 'x-duplicate': '1' }); }
      const stored = publish(body.topic, body);
      if (key) idempotent.set(key, stored);
      return json(stored, 200, { 'x-cost-micros': String(prices.publish), 'x-message-id': stored.id });
    }
    if (url.pathname === '/v1/ack' && request.method === 'POST') {
      const body = await request.json();
      if (!body.topic || !body.id) return error(400, 'bad_request');
      if (!can('subscribe', body.topic)) return error(403, 'forbidden');
      if (!messages.some(m => m.topic === body.topic && m.id === body.id)) return error(404, 'not_found');
      state.acks.push({ topic: body.topic, id: body.id, via: body.via ?? 'http' }); return json({ acked: true });
    }
    if (url.pathname === '/v1/endpoints' && request.method === 'GET') {
      if (!can('notify')) return error(403, 'forbidden');
      return json({ endpoints: [...endpoints].map(([id, value]) => publicEndpoint(id, value)) });
    }
    if (url.pathname === '/v1/endpoints' && request.method === 'POST') {
      const body = await request.json();
      if (body.kind !== 'webpush') return error(403, 'forbidden');
      let address; try { address = JSON.parse(body.address); } catch { return error(400, 'bad_request', { message: 'address is required' }); }
      if (!address?.endpoint?.startsWith('https://') || !address.keys?.p256dh || !address.keys?.auth) return error(400, 'bad_request');
      if (!Array.isArray(body.topics) || !body.topics.length || body.topics.length > 32) return error(400, 'bad_request', { message: 'topics must list 1–32 topics' });
      if (!body.topics.every(t => TOPIC.test(t) && can('subscribe', t) && can('notify', t))) return error(403, 'forbidden');
      if (dry) return json({ dry_run: true, kind: 'webpush', topics: body.topics, estimate_usd_micros: 0, delivery_usd_micros_per_message: prices.deliverPush / 1000, endpoint_rent_usd_micros_per_day: prices.endpointDayNanos / 1000 }, 200, { 'x-cost-micros': '0' });
      let id = [...endpoints].find(([, value]) => value.address === body.address)?.[0];
      const reused = Boolean(id);
      if (!id) { if (endpoints.size >= 5) return error(409, 'conflict'); id = `ep_${++endpointSequence}`; endpoints.set(id, { address: body.address, subscription: address, created: Date.now() }); }
      for (const topic of body.topics) { known.add(topic); if (!subscriptions.some(s => s.endpoint_id === id && s.topic === topic)) subscriptions.push({ id: `sub_${subscriptions.length + 1}_${id}`, topic, endpoint_id: id }); }
      return json(publicEndpoint(id, endpoints.get(id)), reused ? 200 : 201);
    }
    if (url.pathname.startsWith('/v1/endpoints/') && request.method === 'DELETE') {
      const id = url.pathname.split('/')[3];
      if (!can('notify') || !endpoints.delete(id)) return error(404, 'not_found');
      for (let i = subscriptions.length - 1; i >= 0; i--) if (subscriptions[i].endpoint_id === id) subscriptions.splice(i, 1);
      return json({ deleted: true });
    }
    if (url.pathname.startsWith('/v1/subscriptions/') && request.method === 'DELETE') {
      const index = subscriptions.findIndex(s => s.id === url.pathname.split('/')[3]);
      if (!can('notify') || index < 0) return error(404, 'not_found');
      subscriptions.splice(index, 1); return json({ deleted: true });
    }
    const stream = /^\/(.+)\/json$/.exec(url.pathname);
    if (stream && request.method === 'GET') {
      const topics = decodeURIComponent(stream[1]).split(',');
      if (!topics.every(t => TOPIC.test(t) && can('subscribe', t))) return error(403, 'forbidden');
      // A topic must exist (a publish or a push registration creates it).
      if (!topics.every(t => known.has(t))) return error(404, 'not_found');
      const id = url.searchParams.get('id');
      if (id !== null) { if (topics.length !== 1) return error(400, 'bad_request'); return new Response(messages.filter(m => m.topic === topics[0] && m.id === id).map(m => JSON.stringify(m) + '\n').join(''), { headers: { 'content-type': 'application/x-ndjson' } }); }
      const since = url.searchParams.get('since');
      const ours = messages.filter(m => topics.includes(m.topic) && matchesFilters(m, url));
      // `since` is an id (exclusive; an unknown id replays everything), Unix seconds, or `all`.
      const backlog = since === null ? [] : since === 'all' ? ours : /^\d{1,12}$/.test(since) ? ours.filter(m => m.time >= Number(since)) : messages.some(m => m.id === since) ? ours.filter(m => m.id > since) : ours;
      const line = value => encoder.encode(JSON.stringify(value) + '\n');
      if (url.searchParams.get('poll') === '1') return new Response(backlog.map(m => JSON.stringify(m) + '\n').join(''), { headers: { 'content-type': 'application/x-ndjson' } });
      let listener;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(line({ id: 'open', time: 0, event: 'open', topic: topics.join(',') }));
          for (const m of backlog) controller.enqueue(line(m));
          listener = m => { if (topics.includes(m.topic) && matchesFilters(m, url)) controller.enqueue(line(m)); };
          listeners.add(listener);
        },
        cancel() { listeners.delete(listener); },
      });
      request.signal?.addEventListener('abort', () => listeners.delete(listener));
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
    }
    return error(404, 'not_found');
  }
  return Object.assign(state, { handle: handle_, publish });
}
