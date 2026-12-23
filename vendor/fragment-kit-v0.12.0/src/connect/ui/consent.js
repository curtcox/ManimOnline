import { createDialog } from '../../ui/dialog.js';
import { createServicePanel, money } from './common.js';
import { createPendingList } from './pending.js';

/** What the person reads before connecting: where requests go, what they may reach, and what they may cost. */
function consentText(info, { dba, hosts, paidNote }, { element }) {
  const line = (text, attributes) => element('p', text, attributes), list = element('ul');
  list.append(...info.destinations.map(({ origin, actions, names }) => element('li', `${origin} — ${actions.join(', ')} — ${names}`)));
  const text = [
    line(`Requests go through ${info.via}. It keeps this app's device key and credentials; this app only receives service responses.`),
    line('This app will be able to reach:'), list,
    line(`Spending caps: ${money(info.budget.day)} a day, ${money(info.budget.month)} a month. ${paidNote}`),
  ];
  if (info.combinedBudget === false) {
    text.push(line(`${dba} does not keep a combined monthly limit for this app (${hosts?.notjustme ?? 'notjustme.us'} cannot join an app manifest `
      + "yet); each site's monthly limit still applies."));
  }
  if (info.sharedOrigin) {
    text.push(line('Warning: this address is shared by other apps. They can use the same device credential.', { className: 'fk-connect-warning' }));
  }
  if (info.push) text.push(line(`Notifications, if you turn them on, show ${info.push === 'generic' ? 'only the topic name' : 'the message title and text'}.`));
  return text;
}

/**
 * Connect panel and consent dialog. Nothing is created on devicebasedauth.org until "Allow and connect".
 * `onResume(item)` lets the panel offer "Send now" for an approved waiting request; only the app can supply its arguments again.
 */
export function createConnectPanel({ services, container, document = globalThis.document, onChange = () => {}, onError = () => {}, onResume = null,
  paidNote = 'Every paid action shows its price and needs your confirmation.' }) {
  const ui = createServicePanel({ services, container, title: 'Services', document });
  const { section, element, say, button } = ui;
  if (!services.available) {
    say(services.reason);
    section.append(ui.status);
    return { section, destroy: () => section.remove() };
  }
  const info = services.describe(), dba = new URL(info.via).host;
  const dialog = createDialog('Connect services', { document, id: 'fk-connect-consent' });
  const allow = button('Allow and connect', async () => {
    dialog.dialog.close();
    say(`Waiting for ${dba}…`);
    try {
      await services.connect({ consented: true });
    } catch (error) {
      ui.showError(error);
      onError(error);
      return;
    }
    say(`Connected through ${dba}.`);
    onChange(true);
  });
  dialog.body.append(...consentText(info, { dba, hosts: services.hosts, paidNote }, ui), allow, button('Cancel', () => dialog.dialog.close()));

  const balances = element('p', '', { className: 'fk-connect-status', 'aria-label': 'Balances' });
  /** Free last-known values, or one metered summary per site that allowed account:read. */
  async function showBalances() {
    const read = await Promise.all(info.balances.map(async name => [name, await services.balance(name)]));
    const values = Object.entries({ ...services.balances(), ...Object.fromEntries(read) });
    balances.textContent = values.map(([name, { balance }]) => `${name}: ${money(balance)}`).join(' · ') || 'No balance reported yet.';
  }
  const actions = ui.actions(
    button('Connect services…', () => dialog.open()),
    button('Disconnect', () => {
      services.disconnect();
      say('Disconnected.');
      onChange(false);
    }),
    button('Forget this device', () => ui.attempt(async () => {
      await services.forget();
      say('Device forgotten.');
      onChange(false);
    })),
    button('Balances', () => ui.attempt(showBalances)));
  const names = info.destinations.map(({ service }) => service).join(', ');
  section.append(element('p', `Optional: use ${names} through ${info.via}.`), actions, balances, ui.status);
  const waiting = services.pending ? createPendingList({ services, container: section, document, onResume }) : null;
  return {
    section, dialog, waiting,
    open: () => dialog.open(),
    destroy() {
      waiting?.destroy();
      dialog.destroy();
      section.remove();
    },
  };
}
