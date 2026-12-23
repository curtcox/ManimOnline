import { element } from '../../ui/dialog.js';
import { button, field, showError, when } from './common.js';
import { hostText } from '../errors.js';

const STATE_TEXT = {
  open: 'waiting for approvals', ready: 'approved — the requester finishes on notjustme.us', released: 'released',
  rehearsed: 'drill finished — nothing was released',
  cancelled: 'cancelled', vetoed: 'vetoed', denied: 'denied', expired: 'expired',
};

/**
 * notjustme.us requests: start a drill on a secret the app names, follow its requests, cancel one, and open
 * notjustme.us to approve. Approving, signing and any reveal happen there, never in this app. Text only.
 * `secrets` is the app's own list of `{ id, label }`; the owner may have narrowed the grant to fewer.
 */
export function createRequestsPanel({ services, container, secrets, document = globalThis.document }) {
  const site = services.hosts?.notjustme ?? 'notjustme.us';
  const notjustme = services.notjustme;
  const section = element('section', null, { className: 'fk-connect fk-connect-requests', 'aria-label': 'Secret requests' }, document);
  section.append(element('h2', 'Secret requests', {}, document));
  container.append(section);
  if (!notjustme || !Array.isArray(secrets) || !secrets.length) {
    section.append(element('p', services.reason ?? `${site} is not enabled for this app.`, {}, document));
    return { section, destroy() {
      section.remove();
    } };
  }
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' }, document);
  const secret = field('Secret', { 'aria-label': 'Secret' }, document, 'select');
  for (const s of secrets) secret.input.append(element('option', String(s.label ?? s.id), { value: s.id }, document));
  const purpose = field('Why (shown to the people who approve)', { autocomplete: 'off', maxlength: '280', 'aria-label': 'Purpose' }, document);
  const list = element('ul', null, { className: 'fk-connect-list', 'aria-label': 'Requests' }, document);
  let watching = null;
  const stopWatching = () => {
    watching?.abort();
    watching = null;
  };
  // The vault's list gives summaries; full views (from opening or watching) add the matching number and what is missing.
  const details = new Map();
  function row(summary) {
    const detail = details.get(summary.digest);
    const view = detail
      ? { ...summary, matchingNumber: detail.matchingNumber, missing: detail.state === summary.state ? detail.missing : summary.missing }
      : summary;
    const parts = [view.kind, view.purpose || '(no purpose)', hostText(STATE_TEXT[view.state] ?? view.state, services.hosts)];
    if (view.matchingNumber) parts.push(`matching number ${view.matchingNumber}`);
    if (!view.final && view.missing) parts.push(view.missing);
    if (!view.final && view.expiresAt) parts.push(`expires ${when(view.expiresAt, document)}`);
    const item = element('li', parts.join(' — '), {}, document);
    if (!view.final) {
      item.append(' ', button(`Approve on ${site}`, () => {
        try {
          notjustme.handoff.approve(view.secret, view.digest);
          status.textContent = `Opened ${site} in a new tab.`;
        } catch (error) { showError(status, error, document); }
      }, document, { 'aria-label': `Approve ${view.kind} on ${site}` }));
      item.append(' ', button('Cancel', () => {
        status.textContent = 'Cancelling…';
        notjustme.requests.cancel(view.secret, view.digest).then(() => {
          status.textContent = 'Cancelled.';
          refresh();
        }, error => showError(status, error, document));
      }, document, { 'aria-label': `Cancel ${view.kind}` }));
    }
    return item;
  }
  /** `quiet` refreshes (from watching) leave the status line alone unless they fail. */
  function refresh({ quiet = false } = {}) {
    if (!quiet) status.textContent = 'Checking…';
    return notjustme.requests.list(secret.input.value).then(views => {
      list.replaceChildren(...views.map(row));
      if (!quiet) status.textContent = views.length ? '' : 'No requests on this secret.';
    }, error => showError(status, error, document));
  }
  /** Follows one request while the page is visible, at most once a minute; stops on a final state or when another starts. */
  function watch(view) {
    stopWatching();
    const controller = new AbortController();
    watching = controller;
    notjustme.requests.watch(view.secret, view.digest, { signal: controller.signal, onState: next => {
      details.set(next.digest, next);
      if (watching === controller) refresh({ quiet: true });
    } })
      .catch(error => { if (watching === controller) showError(status, error, document); })
      .finally(() => { if (watching === controller) watching = null; });
  }
  const start = button('Start a drill', () => {
    let opening;
    try {
      opening = notjustme.requests.open(secret.input.value, { purpose: purpose.input.value });
    } catch (error) {
      showError(status, error, document);
      return;
    }
    start.disabled = true;
    status.textContent = `Asking ${site}…`;
    opening.then(view => {
      details.set(view.digest, view);
      purpose.input.value = '';
      status.textContent = `Drill started. Matching number ${view.matchingNumber ?? '—'}: approvers should see the same number.`;
      watch(view);
    }, error => showError(status, error, document)).finally(() => { start.disabled = false; });
  }, document);
  const actions = element('div', null, { className: 'fk-connect-actions' }, document);
  actions.append(start, button('Show requests', () => refresh(), document));
  secret.input.onchange = () => {
    stopWatching();
    details.clear();
    list.replaceChildren();
    status.textContent = '';
  };
  section.append(element('p', 'A drill asks the people on a secret\'s procedure to check and sign. Nothing is revealed to this app or anyone else.', {},
    document),
    secret.label, purpose.label, actions, list, status);
  return { section, refresh, destroy() {
    stopWatching();
    section.remove();
  } };
}
