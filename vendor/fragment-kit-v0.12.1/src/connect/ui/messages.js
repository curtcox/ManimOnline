import { plural } from '../../ui/words.js';
import { MESSAGE_LIMITS } from '../subetha.js';
import { createServicePanel } from './common.js';

const INBOX_LIMIT = 200;
const PRIORITIES = [['', 'Default'], ['1', '1 (lowest)'], ['2', '2'], ['4', '4'], ['5', '5 (urgent)']];

/** subetha Messages panel: compose, inbox, topic picker and "Notify me when closed". Messages render as text only. */
export function createMessagesPanel({ services, container, document = globalThis.document }) {
  const { subetha, push } = services;
  const ui = createServicePanel({ services, container, title: 'Messages', className: 'fk-connect-messages', document });
  const { section, element, say, attempt } = ui;
  if (!subetha) return ui.unavailable(services.reason ?? 'subetha is not enabled for this app.');

  const topic = ui.field('Topic', { value: 'inbox' });
  const title = ui.field('Title', { 'aria-label': 'Message title', spellcheck: 'true', maxlength: MESSAGE_LIMITS.title });
  const body = ui.field('Message', { 'aria-label': 'Message text', spellcheck: 'true', maxlength: MESSAGE_LIMITS.message, rows: '3' }, 'textarea');
  const priority = ui.field('Priority', { 'aria-label': 'Message priority' }, 'select');
  const tags = ui.field('Tags (comma-separated)', { 'aria-label': 'Message tags' });
  priority.input.append(...PRIORITIES.map(([value, label]) => element('option', label, { value })));
  const inbox = ui.list('Inbox');
  const names = () => [topic.input.value.trim()];
  function content() {
    const tagList = tags.input.value.split(',').map(tag => tag.trim()).filter(Boolean);
    return {
      ...(title.input.value ? { title: title.input.value } : {}),
      message: body.input.value,
      ...(priority.input.value ? { priority: Number(priority.input.value) } : {}),
      ...(tagList.length ? { tags: tagList } : {}),
    };
  }
  function show(message, note = '') {
    const item = element('li', null, { className: 'fk-connect-message' });
    const rank = message.priority === 3 ? '' : ` · priority ${message.priority}`, labels = message.tags.length ? ` · ${message.tags.join(', ')}` : '';
    item.append(element('strong', `${message.topic}${note}${rank}${labels}`), element('span', ` ${message.title}`),
      element('pre', message.encrypted ? '(End-to-end encrypted. This app cannot read it.)' : message.message));
    if (message.truncated) item.append(element('span', ' (shortened)'));
    inbox.prepend(item);
    while (inbox.children.length > INBOX_LIMIT) inbox.lastChild.remove();
  }

  let listening = null;
  function setListening(controller) {
    listening = controller;
    listen.textContent = controller ? 'Stop listening' : 'Listen';
  }
  const listen = ui.button('Listen', async () => {
    if (listening) {
      listening.abort();
      setListening(null);
      say('Stopped listening.');
      return;
    }
    const controller = new AbortController();
    setListening(controller);
    say('Listening…');
    await attempt(() => subetha.subscribe(names(), { signal: controller.signal, onMessage: message => show(message) }));
    if (listening === controller) setListening(null);
  }, { 'aria-pressed': 'false' });
  const catchUp = ui.button('Catch up', () => attempt(async () => {
    const messages = await subetha.poll(names());
    for (const message of messages) show(message);
    say(`${plural(messages.length, 'new message')}.`);
  }));
  const send = ui.paid('Send', 'subetha.send', () => [topic.input.value.trim(), content()], {
    onDone() { body.input.value = ''; },
  });
  section.append(topic.label, title.label, body.label, priority.label, tags.label, ui.actions(send, listen, catchUp));
  const stopOpen = push ? appendPush({ ui, push, subetha, names, show }) : () => {};
  section.append(element('h3', 'Inbox'), inbox, ui.status);
  return {
    section, show,
    destroy() {
      listening?.abort();
      stopOpen();
      section.remove();
    },
  };
}

/** Notifications while the app is closed. Returns a function that stops handling opened ones. */
function appendPush({ ui, push, subetha, names, show }) {
  const { element, attempt } = ui, pushStatus = element('p', '', { className: 'fk-connect-status' });
  function describe() {
    const { supported, enabled, topics } = push.status(), on = enabled ? `Notifications on for ${topics.join(', ')}.` : 'Notifications are off.';
    pushStatus.textContent = supported ? on : 'This browser cannot show notifications for web apps.';
  }
  const then = action => () => attempt(async () => {
    await action();
    describe();
  });
  ui.section.append(element('h3', 'When this app is closed'), element('p', push.status().note),
    ui.paid('Notify me when closed', 'subetha.push.enable', () => [names()], {
      // Runs inside the confirming click: the permission prompt is requested before any await.
      run: confirmedCost => push.enable({ names: names(), confirmedCost }), onDone: describe,
    }),
    ui.button('Turn off notifications', then(() => push.disable())),
    // subetha removes endpoints itself (expired browser subscriptions, revoked credentials); this asks it.
    ui.button('Check notifications', then(() => push.refresh())), pushStatus);
  describe();
  return push.onOpen(({ name, id }) => attempt(async () => {
    const message = await subetha.get(name, id);
    if (!message) {
      ui.say('That message has expired.');
      return;
    }
    show(message, ' · from a notification');
    // The worker already acked on click when subetha sent an ack link; acking again is free and idempotent.
    await subetha.ack(name, id, { via: 'webpush' });
  }));
}
