import { element } from '../../ui/dialog.js';
import { button, money, showError, when } from './common.js';

const LABELS = { cronly: 'cronly', subetha: 'subetha', hashbin: 'HashBin', notjustme: 'notjustme.us' };
const STATE_TEXT = { waiting: 'waiting for approval', ready: 'approved — ready to send', done: 'sent', denied: 'denied',
  expired: 'expired', cancelled: 'cancelled', uncertain: 'sent, but the reply was lost — check on the service before trying again' };

/**
 * "Waiting for approval": paid calls a gate on devicebasedauth.org is holding (a P2PMFA circle, or a vault procedure).
 * Text only. Cancel withdraws one. "Send now" appears for an approved item only when the app passes `onResume(item)`,
 * because only the app can supply the original document or message again.
 */
export function createPendingList({ services, container, document = globalThis.document, onResume = null }) {
  const section = element('section', null, { className: 'fk-connect-pending', 'aria-label': 'Waiting for approval' }, document);
  const heading = element('h3', 'Waiting for approval', {}, document);
  const list = element('ul', null, { className: 'fk-connect-list' }, document);
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' }, document);
  const check = button('Check approvals', () => {
    status.textContent = 'Checking…';
    services.pending.refresh().then(() => {
      status.textContent = 'Checked.';
      render();
    }, error => showError(status, error, document));
  }, document);
  section.append(heading, list, check, status);
  container.append(section);
  function render(items = services.pending.list()) {
    section.hidden = !items.length;
    list.replaceChildren(...[...items].reverse().map(item => {
      const parts = [`${item.service === 'notjustme'
        ? services.hosts?.notjustme ?? LABELS.notjustme : LABELS[item.service] ?? item.service} ${item.operation.split('.').slice(1).join(' ')}`];
      if (item.name) parts.push(item.name);
      parts.push(STATE_TEXT[item.state] ?? item.state);
      if (['waiting', 'ready'].includes(item.state)) {
        if (item.missing) parts.push(item.missing);
        if (item.notBefore) parts.push(`not before ${when(item.notBefore, document)}`);
        if (item.expiresAt) parts.push(`expires ${when(item.expiresAt, document)}`);
        parts.push(`up to ${money(item.cost)} held`);
      }
      const row = element('li', parts.join(' — '), {}, document);
      if (['waiting', 'ready'].includes(item.state)) {
        row.append(' ', button('Cancel', () => {
          status.textContent = 'Cancelling…';
          services.pending.cancel(item.id).then(() => {
            status.textContent = 'Cancelled; its reserved amount is released.';
            render();
          }, error => showError(status, error, document));
        }, document, { 'aria-label': `Cancel ${parts[0]}` }));
      }
      if (item.state === 'ready' && onResume) {
        row.append(' ', button('Send now', () => {
          let result;
          try {
            result = onResume(item);
          } catch (error) {
            showError(status, error, document);
            return;
          }
          status.textContent = 'Sending…';
          Promise.resolve(result).then(() => {
            status.textContent = 'Sent.';
            render();
          }, error => {
            showError(status, error, document);
            render();
          });
        }, document, { 'aria-label': `Send ${parts[0]} now` }));
      }
      return row;
    }));
  }
  const stop = services.pending.onChange(items => render(items));
  render();
  return { section, render, destroy() {
    stop();
    section.remove();
  } };
}
