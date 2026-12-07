import { createDialog, element } from '../../ui/dialog.js';
import { button, money, showError } from './common.js';
import { createPendingList } from './pending.js';

/** Connect panel and consent dialog. Nothing is created on devicebasedauth.org until "Allow and connect". */
/** `onResume(item)` lets the panel offer "Send now" for an approved waiting request; only the app can supply its arguments again. */
export function createConnectPanel({ services, container, document = globalThis.document, onChange = () => {}, onResume = null }) {
  const section = element('section', null, { className: 'fk-connect', 'aria-label': 'Services' }, document);
  section.append(element('h2', 'Services', {}, document));
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' }, document);
  container.append(section);
  if (!services.available) {
    status.textContent = services.reason; section.append(status);
    return { section, destroy() { section.remove(); } };
  }
  const info = services.describe();
  const dialog = createDialog('Connect services', { document, id: 'fk-connect-consent' });
  const list = element('ul', null, {}, document);
  for (const d of info.destinations) list.append(element('li', `${d.origin} — ${d.actions.join(', ')} — ${d.names}`, {}, document));
  dialog.body.append(
    element('p', `Requests go through ${info.via}. It keeps this app's device key and credentials; this app only receives service responses.`, {}, document),
    element('p', 'This app will be able to reach:', {}, document), list,
    element('p', `Spending caps: ${money(info.budget.day)} a day, ${money(info.budget.month)} a month. Every paid action shows its price and needs your confirmation.`, {}, document));
  if (info.combinedBudget === false) dialog.body.append(element('p', 'devicebasedauth.org does not keep a combined monthly limit for this app (notjustme.us cannot join an app manifest yet); each site\'s monthly limit still applies.', {}, document));
  if (info.sharedOrigin) dialog.body.append(element('p', 'Warning: this address is shared by other apps. They can use the same device credential.', { className: 'fk-connect-warning' }, document));
  if (info.push) dialog.body.append(element('p', `Notifications, if you turn them on, show ${info.push === 'generic' ? 'only the topic name' : 'the message title and text'}.`, {}, document));
  const allow = button('Allow and connect', () => {
    dialog.dialog.close(); status.textContent = 'Waiting for devicebasedauth.org…';
    services.connect({ consented: true }).then(() => { status.textContent = 'Connected through devicebasedauth.org.'; onChange(true); }, error => showError(status, error, document));
  }, document);
  dialog.body.append(allow, button('Cancel', () => dialog.dialog.close(), document));
  const actions = element('div', null, { className: 'fk-connect-actions' }, document);
  actions.append(
    button('Connect services…', () => dialog.open(), document),
    button('Disconnect', () => { services.disconnect(); status.textContent = 'Disconnected.'; onChange(false); }, document),
    button('Forget this device', () => { services.forget().then(() => { status.textContent = 'Device forgotten.'; onChange(false); }, error => showError(status, error, document)); }, document));
  // Balances: free last-known values, or one metered summary per site that allowed account:read.
  const balances = element('p', '', { className: 'fk-connect-status', 'aria-label': 'Balances' }, document);
  const showBalances = values => { balances.textContent = Object.entries(values).map(([name, v]) => `${name}: ${money(v.balance)}`).join(' · ') || 'No balance reported yet.'; };
  actions.append(button('Balances', () => {
    if (!info.balances.length) return showBalances(services.balances());
    Promise.all(info.balances.map(name => services.balance(name).then(v => [name, v]))).then(list => showBalances({ ...services.balances(), ...Object.fromEntries(list) }), error => showError(status, error, document));
  }, document));
  section.append(element('p', `Optional: use ${info.destinations.map(d => d.service).join(', ')} through ${info.via}.`, {}, document), actions, balances, status);
  const waiting = services.pending ? createPendingList({ services, container: section, document, onResume }) : null;
  return { section, dialog, waiting, destroy() { waiting?.destroy(); dialog.destroy(); section.remove(); } };
}
