import { ServiceError } from './errors.js';
import { HANDLE } from './subetha.js';
import { decode64 } from '../core/bytes.js';
import { ID, isPlainObject } from '../core/validate.js';
import { MESSAGE_TYPES } from '../core/formats.js';

const SERVICE = 'subetha';
const PUSH_KEY = 'services:push';
export const PUSH_MESSAGES = Object.freeze({ open: MESSAGE_TYPES.pushOpen, pending: MESSAGE_TYPES.pushPending });

/** Parses a worker handover `{topic, id}`; the full topic is `@<handle>/<ns>_<name>`. */
export function parseHandover(data, names) {
  if (!isPlainObject(data) || data.type !== PUSH_MESSAGES.open || typeof data.id !== 'string' || !ID.test(data.id) || typeof data.topic !== 'string')
    return null;
  const match = /^@([^/]+)\/(.+)$/.exec(data.topic);
  if (!match || !HANDLE.test(match[1]) || !ID.test(match[2])) return null;
  const parsed = names.parse(match[2]);
  return parsed ? Object.freeze({ name: parsed.name, id: data.id }) : null;
}

/** USD from subetha's price table (`price_nanos`, standard tier: the highest). */
const nanos = value => Number.isSafeInteger(value) && value >= 0 ? value / 1e9 : null;
/** Only the parts subetha compares: re-registering the same address reuses the endpoint. */
function address(subscription) {
  const value = subscription.toJSON?.() ?? {};
  const out = JSON.stringify({ endpoint: value.endpoint, keys: { p256dh: value.keys?.p256dh, auth: value.keys?.auth } });
  if (typeof value.endpoint !== 'string' || !value.endpoint.startsWith('https://') || !value.keys?.p256dh || !value.keys?.auth || out.length > 4096)
    throw new ServiceError('invalid', 'The browser push subscription is unusable.', { service: SERVICE });
  return out;
}

export function createPush({
    transport, paid, subetha, config, storage, appName = '', navigator = globalThis.navigator, Notification = globalThis.Notification,
    PushManager = globalThis.PushManager, timeout = 10000,
}) {
  const supported = Boolean(navigator?.serviceWorker && PushManager && Notification);
  function stored() {
    try {
      const value = JSON.parse(storage.getItem(PUSH_KEY) ?? 'null');
      return isPlainObject(value) && ID.test(value.endpointId) && Array.isArray(value.topics) ? value : null;
    } catch { return null; }
  }
  const list = names => {
    if (!Array.isArray(names) || !names.length || names.length > 16 || new Set(names).size !== names.length)
      throw new ServiceError('invalid', 'Choose 1–16 topics for notifications.', { service: SERVICE });
    return names.map(name => subetha.names.qualify(name).name);
  };
  const can = () => {
    if (!config.actions.includes('notify')) throw new ServiceError('forbidden_action', 'This app did not ask for subetha notify access.', { service: SERVICE });
  };
  const missing = error => error instanceof ServiceError && error.code === 'not_found';
  async function registration() {
    let timer;
    try {
      return await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => {
        timer = setTimeout(() =>
          reject(new ServiceError('push_unsupported', 'Notifications need this app’s offline service worker. Reload once online, then try again.',
            { service: SERVICE })), timeout);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function vapidKey(signal) {
    const { json } = await transport.send({ service: SERVICE, path: '/v1/config', signal });
    if (json?.vapid_public_key === null) throw new ServiceError('push_unsupported', 'subetha has not turned on Web Push yet.', { service: SERVICE });
    try {
      const key = decode64(json?.vapid_public_key, 65);
      if (key.length !== 65 || key[0] !== 4) throw new Error('bad key');
      return key;
    } catch { throw new ServiceError('invalid_response', 'subetha sent an invalid notification key.', { service: SERVICE }); }
  }
  const forget = () => storage.removeItem(PUSH_KEY);
  const api = Object.freeze({
    /** Reads state only; it never prompts, subscribes or makes a request. */
    status() {
      const value = stored();
      return Object.freeze({
        supported, permission: supported ? Notification.permission : 'unsupported', enabled: Boolean(value),
        endpointId: value?.endpointId ?? null,
        topics: value ? [...value.topics] : [], notification: config.push?.notification ?? 'generic',
        note: 'On iPhone and iPad, notifications arrive only when this app is installed to the Home Screen (iOS 16.4 or later).',
      });
    },
    /**
     * Turning push on costs nothing up front; each delivered notification and each day the endpoint exists is charged
     * to the account later. The quote reads subetha's public price table and shows those ongoing prices.
     */
    async quote(names) {
      can();
      const short = list(names);
      const { json } = await transport.send({ service: SERVICE, path: '/v1/prices' });
      const perMessage = nanos(json?.skus?.deliver_push?.price_nanos?.standard), perDay = nanos(json?.skus?.endpoint_day?.price_nanos?.standard);
      if (perMessage === null || perDay === null) throw new ServiceError('invalid_response', 'subetha sent an invalid price table.', { service: SERVICE });
      return paid.remember('subetha.push.enable', [short], 0, { perMessage, perDay });
    },
    /** Call synchronously from the click: the permission prompt and budget reservation happen before any await. */
    enable({ names, confirmedCost, signal } = {}) {
      can();
      if (!supported) return Promise.reject(new ServiceError('push_unsupported', 'This browser cannot show notifications for web apps.', { service: SERVICE }));
      let short, permission, reservation;
      try {
        short = list(names);
        permission = Notification.requestPermission();
        reservation = paid.reserve('subetha.push.enable', [short], confirmedCost);
      } catch (error) { return Promise.reject(error); }
      return (async () => {
        let subscription, created = false, endpointId;
        try {
          if (await permission !== 'granted') throw new ServiceError('permission', 'Notifications were not allowed in this browser.', { service: SERVICE });
          const key = await vapidKey(signal);
          const worker = await registration();
          subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
          const topics = await Promise.all(short.map(name => subetha.topicFor(name, signal)));
          // One request registers the device-owned endpoint and subscribes it; the same address reuses it (200).
          const response = await transport.send({
            service: SERVICE, method: 'POST', path: '/v1/endpoints',
            body: { kind: 'webpush', address: address(subscription), topics, ...(appName ? { name: String(appName).slice(0, 100) } : {}) },
            signal,
          });
          const endpoint = response.json;
          if (!ID.test(endpoint?.id ?? '')) throw new ServiceError('invalid_response', 'subetha sent an invalid endpoint.', { service: SERVICE });
          endpointId = endpoint.id;
          created = response.status === 201;
          // Re-registering only adds topics; drop the ones no longer chosen.
          for (const sub of Array.isArray(endpoint.subscriptions) ? endpoint.subscriptions : []) {
            if (isPlainObject(sub) && ID.test(sub.id ?? '') && !topics.includes(sub.topic))
              await transport.send({ service: SERVICE, method: 'DELETE', path: `/v1/subscriptions/${sub.id}`, signal }).catch(error => {
                if (!missing(error)) throw error;
              });
          }
          // Only the endpoint id and topic names are kept; the push subscription stays in the browser.
          storage.setItem(PUSH_KEY, JSON.stringify({ endpointId, topics: short }));
          reservation.settle(0);
          return api.status();
        } catch (error) {
          // Never delete an endpoint this call did not create: a reused one was already working.
          if (created && endpointId) await transport.send({ service: SERVICE, method: 'DELETE', path: `/v1/endpoints/${endpointId}` }).catch(() => {});
          if (created || !endpointId) await subscription?.unsubscribe().catch(() => {});
          reservation.settle(0);
          throw error;
        }
      })();
    },
    /** subetha deletes endpoints itself (gone subscriptions, revoked credentials, unlinking); an endpoint already gone counts as off. */
    async disable({ signal } = {}) {
      const value = stored();
      if (supported) {
        const worker = await navigator.serviceWorker.getRegistration?.();
        await (await worker?.pushManager?.getSubscription())?.unsubscribe();
      }
      if (value) {
        try {
          await transport.send({ service: SERVICE, method: 'DELETE', path: `/v1/endpoints/${value.endpointId}`, signal });
        } catch (error) { if (!missing(error)) throw error; }
        forget();
      }
      return api.status();
    },
    /** Compares the stored endpoint with this device's endpoints on subetha and forgets it when subetha has removed it. */
    async refresh({ signal } = {}) {
      const value = stored();
      if (!value) return api.status();
      const { json } = await transport.send({ service: SERVICE, path: '/v1/endpoints', signal });
      if (!Array.isArray(json?.endpoints)) throw new ServiceError('invalid_response', 'subetha sent an invalid endpoint list.', { service: SERVICE });
      const current = json.endpoints.find(e => isPlainObject(e) && e.id === value.endpointId);
      if (!current) forget();
      else {
        const topics =
          (Array.isArray(current.subscriptions)
            ? current.subscriptions
            : []).map(s => isPlainObject(s) && typeof s.topic === 'string' ? /^@[^/]+\/(.+)$/.exec(s.topic)?.[1] : null).map(full =>
              full && subetha.names.parse(full)?.name).filter(Boolean);
        storage.setItem(PUSH_KEY, JSON.stringify({ endpointId: value.endpointId, topics }));
      }
      return api.status();
    },
    /** Receives `{name, id}` when a notification is clicked; the page then fetches the whole message and acks it. */
    onOpen(callback) {
      if (!supported) return () => {};
      const container = navigator.serviceWorker;
      const receive = event => {
        const value = parseHandover(event.data, subetha.names);
        if (value) callback(value);
      };
      container.addEventListener('message', receive);
      container.ready.then(worker => worker.active?.postMessage({ type: PUSH_MESSAGES.pending })).catch(() => {});
      return () => container.removeEventListener('message', receive);
    },
  });
  return api;
}
