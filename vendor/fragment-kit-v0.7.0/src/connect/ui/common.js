import { element } from '../../ui/dialog.js';

export const money = value => `$${Number(value).toFixed(value > 0 && value < 0.01 ? 6 : 2)}`;
export const button = (label, onClick, document, attributes = {}) => { const node = element('button', label, { type: 'button', ...attributes }, document); node.onclick = onClick; return node; };

/**
 * Shows an error as text. An unlinked account, a missing subetha handle or a low balance gets a button that opens the
 * service's own page (fixed kit URLs, never one from a response).
 */
export function showError(status, error, document) {
  status.replaceChildren(document.createTextNode(error?.message ?? 'Something went wrong.'));
  const action = { not_linked: 'to link', no_handle: 'to choose a handle', payment_required: 'to add funds' }[error?.code];
  const url = error?.code === 'payment_required' ? error.depositUrl : error?.linkUrl;
  if (action && url) status.append(' ', button(`Open ${new URL(url).hostname} ${action}`, () => document.defaultView.open(url, '_blank', 'noopener,noreferrer'), document));
}

/**
 * Quote, then confirm. The first click asks the service for a price; the
 * second click (on "Confirm …") calls `run(confirmedCost)` synchronously, so
 * permission prompts stay inside that click.
 */
export function paidAction({ label, quote, run, status, document, onDone = () => {} }) {
  const wrap = element('span', null, { className: 'fk-connect-paid' }, document);
  const start = button(label, async () => {
    start.disabled = true; status.textContent = 'Getting a price…';
    try {
      const price = await quote();
      const confirm = button(`Confirm ${label.toLowerCase()} (up to ${money(price.cost)})`, () => {
        confirm.remove(); cancel.remove(); start.hidden = false;
        let pending;
        try { pending = run(price.cost); } catch (error) { showError(status, error, document); return; }
        status.textContent = 'Working…';
        Promise.resolve(pending).then(result => {
          // A gate on devicebasedauth.org holds it: it appears under "Waiting for approval" with its reserved amount.
          if (typeof result?.pending === 'string') { status.textContent = 'Waiting for approval on devicebasedauth.org. See "Waiting for approval".'; return; }
          status.textContent = 'Done.'; onDone(result);
        }, error => showError(status, error, document));
      }, document, { className: 'fk-connect-confirm' });
      const cancel = button('Cancel', () => { confirm.remove(); cancel.remove(); start.hidden = false; status.textContent = 'Cancelled.'; }, document);
      start.hidden = true; wrap.append(confirm, cancel);
      const ongoing = Number.isFinite(price.perMessage) ? ` After that, each notification costs ${money(price.perMessage)} and the endpoint ${money(price.perDay)} a day.` : '';
      status.textContent = `${label} costs up to ${money(price.cost)}.${ongoing}${price.sufficient === false ? ' Your balance on that service looks too low for it.' : ''} Confirm to continue.`;
      confirm.focus();
    } catch (error) { showError(status, error, document); }
    finally { start.disabled = false; }
  }, document);
  wrap.append(start);
  return wrap;
}

export function field(labelText, attributes, document, tag = 'input') {
  const label = element('label', labelText + ' ', {}, document), input = element(tag, null, attributes, document);
  label.append(input); return { label, input };
}
