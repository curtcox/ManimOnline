import { activeFeedbackPanel, getRuntimeContext } from '../core/runtime-context.js';
import { element } from './dialog.js';

// Answers the reader can act on alone. Everything else may be a defect, so it can be reported.
// The codes are ServiceError's, LibraryError's and the publish SDK's.
const EXPECTED_CODES = new Set(['access_denied', 'cancelled', 'canceled', 'denied', 'conflict', 'not_linked', 'no_handle',
  'payment_required', 'insufficient_balance', 'gate_pending', 'not_connected', 'disconnected', 'not_found', 'gone', 'missing',
  'name_taken', 'invalid_name', 'price_changed', 'budget_exceeded', 'rate_limited', 'offline', 'popup_blocked', 'popup_severed', 'too_large',
  'aborted', 'busy', 'budget', 'limit_exceeded', 'permission', 'consent', 'not_granted', 'closed', 'quote_required', 'push_unsupported', 'invalid',
  'exists', 'decision', 'wrong-type', 'too-large', 'quota', 'changed', 'unpublished']);
const EXPECTED_NAMES = new Set(['AbortError', 'NotAllowedError']);
const IGNORED_UNCAUGHT = /^(?:Uncaught )?(?:Script error\.?|ResizeObserver loop .*)$/;

/** Whether `error` could be a defect, rather than a choice or a limit its message explains. */
export function isReportable(error) {
  if (!error || error.expected === true) return false;
  return error.reportable === true || !(EXPECTED_NAMES.has(error.name) || EXPECTED_CODES.has(error.code));
}

/** What a report says about an error: every field that helps find it, and nothing else of its. */
export function describeError(error, { doing = '' } = {}) {
  const message = String(error?.message || error || 'Unknown error');
  const lines = [...(doing ? [`While: ${doing}`] : []), `Message: ${message}`];
  for (const key of ['name', 'code', 'service', 'status', 'requestId']) {
    if (['string', 'number'].includes(typeof error?.[key]) && error[key] !== '' && error[key] !== 'Error') lines.push(`${key}: ${error[key]}`);
  }
  for (let cause = error?.cause, depth = 0; cause && depth < 3; cause = cause.cause, depth++)
    lines.push(`Caused by: ${cause.name ?? 'Error'}: ${cause.message ?? cause}`);
  if (typeof error?.stack === 'string') lines.push('', error.stack.split('\n').slice(0, 12).join('\n'));
  return { title: `${doing ? `${doing}: ` : ''}${message}`.slice(0, 160), text: lines.join('\n') };
}

/** A button that opens the bug report filled in with `error`, or null when reporting is off. */
export function reportButton(error, { doing = '', document = globalThis.document, onOpen = () => {} } = {}) {
  if (!isReportable(error) || typeof activeFeedbackPanel(document)?.reportError !== 'function') return null;
  activeFeedbackPanel(document).noteError?.(error, { doing });
  const at = new Date().toISOString();
  const button = element('button', 'Report this problem', { type: 'button', className: 'fk-report-error' }, document);
  button.onclick = () => {
    activeFeedbackPanel(document)?.reportError?.(error, { doing, at });
    onOpen();
  };
  return button;
}

/**
 * Shows `error` in a status element, with a way to report it when it may be a defect.
 * `instructions`: this caller's plain `Error`s tell the reader what to do next, so are not reportable.
 */
export function showFailure(node, error, { doing = '', document = node?.ownerDocument ?? globalThis.document, instructions = false } = {}) {
  const message = error?.message || 'Something went wrong.';
  node.textContent = message;
  if (instructions && error?.name === 'Error' && !error.code) return;
  if (isReportable(error)) getRuntimeContext(document).collector?.record?.('error', `${doing ? `${doing}: ` : ''}${message}`, 'shown to the reader');
  const button = reportButton(error, { doing, document });
  if (button) node.append(' ', button);
}

/**
 * Offers a report for errors nothing caught, in a small notice that can be dismissed. The same
 * message is offered once. Returns a function that stops it.
 */
export function watchUncaught(document = globalThis.document) {
  const view = document?.defaultView, offered = new Set();
  if (!view?.addEventListener) return () => {};
  let notice = null;
  const offer = error => {
    const message = String(error?.message || error || '');
    if (!message || IGNORED_UNCAUGHT.test(message) || offered.has(message) || offered.size >= 20) return;
    const button = reportButton(error, { doing: 'Unexpected error', document, onOpen: () => notice?.remove() });
    if (!button) return;
    offered.add(message);
    notice?.remove();
    const dismiss = element('button', 'Dismiss', { type: 'button' }, document);
    dismiss.onclick = () => notice.remove();
    notice = element('div', null, { className: 'fk-error-notice', role: 'alert' }, document);
    notice.append(element('span', `Something went wrong: ${message.slice(0, 200)}`, {}, document), button, dismiss);
    document.body.append(notice);
  };
  // A failed image or script also fires 'error'; only script errors carry a message.
  const onError = event => {
    if (event.error || event.message) offer(event.error ?? new Error(event.message));
  };
  const onRejection = event => offer(event.reason instanceof Error ? event.reason : new Error(String(event.reason ?? 'Unhandled promise rejection')));
  view.addEventListener('error', onError);
  view.addEventListener('unhandledrejection', onRejection);
  return () => {
    view.removeEventListener('error', onError);
    view.removeEventListener('unhandledrejection', onRejection);
    notice?.remove();
  };
}
