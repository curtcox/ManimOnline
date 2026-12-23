import { createElements, element } from '../../ui/dialog.js';
import { showFailure } from '../../ui/on-error.js';

export const money = value => `$${Number(value).toFixed(value > 0 && value < 0.01 ? 6 : 2)}`;
export function button(label, onClick, document, attributes) {
  const node = createElements(document).button(label, null, attributes);
  node.onclick = onClick;
  return node;
}

const NEXT_STEPS = { not_linked: 'to link', no_handle: 'to choose a handle', payment_required: 'to add funds' };
/**
 * Shows an error as text. An unlinked account, a missing subetha handle or a low balance gets a button that opens the
 * service's own page (fixed kit URLs, never one from a response).
 */
export function showError(status, error, document, doing = '') {
  showFailure(status, error, { doing, document });
  const step = NEXT_STEPS[error?.code], url = error?.code === 'payment_required' ? error.depositUrl : error?.linkUrl;
  if (!step || !url) return;
  status.append(' ', button(`Open ${new URL(url).hostname} ${step}`, () => document.defaultView.open(url, '_blank', 'noopener,noreferrer'), document));
}

/**
 * Quote, then confirm. The first click asks the service for a price; the
 * second click (on "Confirm …") calls `run(confirmedCost)` synchronously, so
 * permission prompts stay inside that click.
 */
export function paidAction({ label, quote, run, status, document, hosts, onDone = () => {} }) {
  const wrap = element('span', null, { className: 'fk-connect-paid' }, document);
  const say = text => {
    status.textContent = text;
  };
  const failed = error => showError(status, error, document);
  function finish(result) {
    // A gate on devicebasedauth.org holds it: it appears under "Waiting for approval" with its reserved amount.
    if (typeof result?.pending === 'string') {
      say(`Waiting for approval on ${hosts?.dba ?? 'devicebasedauth.org'}. See "Waiting for approval".`);
      return;
    }
    say('Done.');
    onDone(result);
  }
  function ask({ cost, perMessage, perDay, sufficient }) {
    const close = () => {
      confirm.remove();
      cancel.remove();
      start.hidden = false;
    };
    const confirm = button(`Confirm ${label.toLowerCase()} (up to ${money(cost)})`, () => {
      close();
      let pending;
      try {
        pending = run(cost);
      } catch (error) {
        failed(error);
        return;
      }
      say('Working…');
      Promise.resolve(pending).then(finish, failed);
    }, document, { className: 'fk-connect-confirm' });
    const cancel = button('Cancel', () => {
      close();
      say('Cancelled.');
    }, document);
    start.hidden = true;
    wrap.append(confirm, cancel);
    const ongoing = Number.isFinite(perMessage)
      ? ` After that, each notification costs ${money(perMessage)} and the endpoint ${money(perDay)} a day.` : '';
    const low = sufficient === false ? ' Your balance on that service looks too low for it.' : '';
    say(`${label} costs up to ${money(cost)}.${ongoing}${low} Confirm to continue.`);
    confirm.focus();
  }
  const start = button(label, async () => {
    start.disabled = true;
    say('Getting a price…');
    try {
      ask(await quote());
    } catch (error) { failed(error); }
    start.disabled = false;
  }, document);
  wrap.append(start);
  return wrap;
}

export function field(labelText, attributes, document, tag = 'input') {
  const label = element('label', `${labelText} `, {}, document), input = element(tag, null, attributes, document);
  label.append(input);
  return { label, input };
}
/** Epoch seconds in the reader's language; empty when unknown. */
export function when(seconds, document) {
  if (!Number.isSafeInteger(seconds)) return '';
  return new Date(seconds * 1000).toLocaleString(document.defaultView?.navigator?.language, { dateStyle: 'medium', timeStyle: 'short' });
}

/** A service panel's section with its status line, and the parts such panels are built from. */
export function createServicePanel({ services, container, title, className, document }) {
  const { element: node } = createElements(document);
  const section = node('section', null, { className: ['fk-connect', className].filter(Boolean).join(' '), 'aria-label': title });
  const status = node('p', '', { role: 'status', className: 'fk-connect-status' });
  section.append(node('h2', title));
  container.append(section);
  const parts = {
    section,
    status,
    element: node,
    say(text) { status.textContent = text; },
    showError: error => showError(status, error, document),
    /** Runs `action` and shows what goes wrong; resolves to undefined then. */
    async attempt(action) {
      try {
        return await action();
      } catch (error) {
        parts.showError(error);
        return undefined;
      }
    },
    button: (label, onClick, attributes) => button(label, onClick, document, attributes),
    /** A field named by its label. Browsers do not complete or correct it: these are identifiers. */
    field: (label, attributes, tag) => field(label, { autocomplete: 'off', spellcheck: 'false', 'aria-label': label, ...attributes }, document, tag),
    list: (label, attributes) => node('ul', null, { className: 'fk-connect-list', 'aria-label': label, ...attributes }),
    actions(...nodes) {
      const row = node('div', null, { className: 'fk-connect-actions' });
      row.append(...nodes);
      return row;
    },
    /**
     * A paid service call by its operation name, such as `cronly.jobs.save`. `args()` gives the arguments, read again
     * for the quote and for the call, so an edit in between is refused rather than sent at the old price.
     */
    paid(label, operation, args, { onDone, run } = {}) {
      const path = operation.split('.'), name = path.pop();
      const call = (...values) => path.reduce((part, key) => part[key], services)[name](...values);
      return paidAction({
        label, hosts: services.hosts, document, status, onDone,
        quote: () => services.quote(operation, ...args()),
        run: run ?? (confirmedCost => call(...args(), { confirmedCost })),
      });
    },
    unavailable(reason) {
      section.append(node('p', reason));
      return { section, destroy: () => section.remove() };
    },
  };
  return Object.freeze(parts);
}
