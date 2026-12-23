/* Opt-in classic worker script: importScripts it after sw-core.js.
   It holds no credentials and never contacts devicebasedauth.org. Its only request is
   subetha's per-message ack link, posted credential-free when a notification is clicked,
   and only to exactly <ackOrigin>/v1/hooks/webpush/ack for that message (ackOrigin: the app's
   subetha origin, https://subetha.us unless self.FragmentKitPushConfig.ackOrigin names another).
   Notifications are text only; a click opens the app at its scope root and hands
   over only the topic name and message id, never message content or a message URL. */
(() => {
  const options = self.FragmentKitPushConfig ?? {};
  const mode = options.notification ?? 'generic';
  if (!['generic', 'text'].includes(mode)) throw new Error('Invalid push notification mode.');
  const appName = typeof options.appName === 'string' ? options.appName.slice(0, 64) : '';
  const MAX_PAYLOAD = 4096, OPEN = 'fragment-kit-push-open', PENDING = 'fragment-kit-push-pending';
  const ID = /^[A-Za-z0-9_-]{1,64}$/;
  const TOPIC = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}$/;
  const ACK_ORIGIN = options.ackOrigin ?? 'https://subetha.us';
  if (typeof ACK_ORIGIN !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/.test(ACK_ORIGIN) || new URL(ACK_ORIGIN).origin !== ACK_ORIGIN)
    throw new Error('Invalid push ack origin.');
  const ACK_PATH = '/v1/hooks/webpush/ack', ACK_TOKEN = /^[A-Za-z0-9_-]{22}$/;
  /** subetha's ack link for exactly this message, or null. Nothing else is ever fetched. */
  function ackUrl(value, topic, id) {
    try {
      const url = new URL(value);
      const params = [...url.searchParams.keys()];
      if (url.origin !== ACK_ORIGIN || url.pathname !== ACK_PATH || url.username || url.password || url.hash || params.length !== 3
        || url.searchParams.get('topic') !== topic || url.searchParams.get('id') !== id || !ACK_TOKEN.test(url.searchParams.get('t') ?? '')) return null;
      return url.href;
    } catch { return null; }
  }
  // Control and bidirectional-override characters are removed so text cannot disguise itself.
  const clean = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim().slice(0, max) : '';
  const pending = [];
  function parse(data) {
    try {
      const bytes = data?.arrayBuffer?.();
      if (!bytes || bytes.byteLength > MAX_PAYLOAD) return null;
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!value || typeof value !== 'object' || Array.isArray(value) || !ID.test(value.id ?? '') || !TOPIC.test(value.topic ?? '')) return null;
      return value;
    } catch { return null; }
  }
  self.addEventListener('push', event => {
    const message = parse(event.data);
    // Encrypted messages (`enc`) carry ciphertext: never shown as text, whatever the mode.
    const text = mode === 'text' && message && message.enc === undefined;
    const title = !message
      ? (appName || 'New message')
      : text ? (clean(message.title, 120) || clean(message.topic, 120)) : `New message in ${clean(message.topic, 120)}`;
    const body = text ? clean(message.message, 240) : '';
    const ack = message ? ackUrl(message.ack_url, message.topic, message.id) : null;
    // No icon, image, badge, actions or URL from the message; the ack link is kept only for the click.
    event.waitUntil(self.registration.showNotification(title, {
      body, tag: message ? message.id : 'fragment-kit-push',
      data: message ? { id: message.id, topic: message.topic, ...(ack ? { ack } : {}) } : null,
    }));
  });
  self.addEventListener('notificationclick', event => {
    event.notification.close();
    const data = event.notification.data;
    const handover = data && ID.test(data.id ?? '') && TOPIC.test(data.topic ?? '') ? { type: OPEN, id: data.id, topic: data.topic } : null;
    const scope = self.registration.scope;
    const ack = handover ? ackUrl(data.ack, data.topic, data.id) : null;
    event.waitUntil((async () => {
      // Clicking acknowledges the message on subetha (stopping any escalation), even if the page never loads. The answer is opaque.
      if (ack) await self.fetch(ack, {
        method: 'POST', mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', keepalive: true,
      }).catch(() => {});
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find(client => client.url.startsWith(scope));
      if (existing) {
        await existing.focus?.();
        if (handover) existing.postMessage(handover);
        return;
      }
      if (handover) {
        pending.push(handover);
        if (pending.length > 16) pending.shift();
      }
      await self.clients.openWindow(scope);
    })());
  });
  self.addEventListener('message', event => {
    if (event.data?.type !== PENDING) return;
    const items = pending.splice(0);
    for (const item of items) event.source?.postMessage(item);
  });
})();
