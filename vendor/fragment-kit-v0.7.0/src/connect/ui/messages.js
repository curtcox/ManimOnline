import { element } from '../../ui/dialog.js';
import { button, field, paidAction, showError } from './common.js';

const INBOX_LIMIT = 200;
/** subetha Messages panel: compose, inbox, topic picker and "Notify me when closed". Messages render as text only. */
export function createMessagesPanel({ services, container, document = globalThis.document }) {
  const subetha = services.subetha, push = services.push;
  const section = element('section', null, { className: 'fk-connect fk-connect-messages', 'aria-label': 'Messages' }, document);
  section.append(element('h2', 'Messages', {}, document));
  container.append(section);
  if (!subetha) { section.append(element('p', services.reason ?? 'subetha is not enabled for this app.', {}, document)); return { section, destroy() { section.remove(); } }; }
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' }, document);
  const topic = field('Topic', { autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Topic', value: 'inbox' }, document);
  const title = field('Title', { autocomplete: 'off', 'aria-label': 'Message title', maxlength: '256' }, document);
  const body = field('Message', { 'aria-label': 'Message text', maxlength: '4096', rows: '3' }, document, 'textarea');
  const priority = field('Priority', { 'aria-label': 'Message priority' }, document, 'select');
  for (const [value, label] of [['', 'Default'], ['1', '1 (lowest)'], ['2', '2'], ['4', '4'], ['5', '5 (urgent)']]) priority.input.append(element('option', label, { value }, document));
  const tags = field('Tags (comma-separated)', { autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Message tags' }, document);
  const inbox = element('ul', null, { className: 'fk-connect-list', 'aria-label': 'Inbox' }, document);
  const names = () => [topic.input.value.trim()];
  const tagList = () => tags.input.value.split(',').map(t => t.trim()).filter(Boolean);
  const content = () => ({ ...(title.input.value ? { title: title.input.value } : {}), message: body.input.value, ...(priority.input.value ? { priority: Number(priority.input.value) } : {}), ...(tagList().length ? { tags: tagList() } : {}) });
  function show(message, note = '') {
    const item = element('li', null, { className: 'fk-connect-message' }, document);
    const meta = `${message.priority !== 3 ? ` · priority ${message.priority}` : ''}${message.tags.length ? ` · ${message.tags.join(', ')}` : ''}`;
    item.append(element('strong', `${message.topic}${note}${meta}`, {}, document), element('span', ` ${message.title}`, {}, document),
      element('pre', message.encrypted ? '(End-to-end encrypted. This app cannot read it.)' : message.message, {}, document));
    if (message.truncated) item.append(element('span', ' (shortened)', {}, document));
    inbox.prepend(item);
    while (inbox.children.length > INBOX_LIMIT) inbox.lastChild.remove();
  }
  let listening = null;
  const listen = button('Listen', () => {
    if (listening) { listening.abort(); listening = null; listen.textContent = 'Listen'; status.textContent = 'Stopped listening.'; return; }
    const controller = new AbortController(); listening = controller; listen.textContent = 'Stop listening';
    status.textContent = 'Listening…';
    subetha.subscribe(names(), { signal: controller.signal, onMessage: message => show(message) })
      .catch(error => showError(status, error, document))
      .finally(() => { if (listening === controller) { listening = null; listen.textContent = 'Listen'; } });
  }, document, { 'aria-pressed': 'false' });
  const catchUp = button('Catch up', async () => {
    try { const list = await subetha.poll(names()); list.forEach(m => show(m)); status.textContent = `${list.length} new message${list.length === 1 ? '' : 's'}.`; } catch (error) { showError(status, error, document); }
  }, document);
  const actions = element('div', null, { className: 'fk-connect-actions' }, document);
  actions.append(paidAction({ label: 'Send', document, status, quote: () => services.quote('subetha.send', topic.input.value.trim(), content()), run: cost => subetha.send(topic.input.value.trim(), content(), { confirmedCost: cost }), onDone: () => { body.input.value = ''; } }), listen, catchUp);
  section.append(topic.label, title.label, body.label, priority.label, tags.label, actions);
  let stopOpen = () => {};
  if (push) {
    const pushStatus = element('p', '', { className: 'fk-connect-status' }, document);
    const describe = () => { const s = push.status(); pushStatus.textContent = !s.supported ? 'This browser cannot show notifications for web apps.' : s.enabled ? `Notifications on for ${s.topics.join(', ')}.` : 'Notifications are off.'; };
    const notify = paidAction({ label: 'Notify me when closed', document, status, quote: () => services.quote('subetha.push.enable', names()),
      // Runs inside the confirming click: the permission prompt is requested before any await.
      run: cost => push.enable({ names: names(), confirmedCost: cost }), onDone: describe });
    const off = button('Turn off notifications', () => { push.disable().then(describe, error => showError(status, error, document)); }, document);
    // subetha removes endpoints itself (expired browser subscriptions, revoked credentials); this asks it.
    const check = button('Check notifications', () => { push.refresh().then(describe, error => showError(status, error, document)); }, document);
    section.append(element('h3', 'When this app is closed', {}, document), element('p', push.status().note, {}, document), notify, off, check, pushStatus);
    describe();
    stopOpen = push.onOpen(async ({ name, id }) => {
      // The worker already acked on click when subetha sent an ack link; acking again is free and idempotent.
      try { const message = await subetha.get(name, id); if (message) { show(message, ' · from a notification'); await subetha.ack(name, id, { via: 'webpush' }); } else status.textContent = 'That message has expired.'; }
      catch (error) { showError(status, error, document); }
    });
  }
  section.append(element('h3', 'Inbox', {}, document), inbox, status);
  return { section, show, destroy() { listening?.abort(); stopOpen(); section.remove(); } };
}
