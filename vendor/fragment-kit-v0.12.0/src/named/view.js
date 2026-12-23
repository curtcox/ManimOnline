import { button, field, showError } from '../connect/ui/common.js';
import { createDialog, createElements } from '../ui/dialog.js';
import { formatDate } from '../ui/words.js';

export const pathOf = name => `/${name}`;
/** ` on <date>`, or nothing when the service did not say when. */
export const onDate = at => at && Number.isFinite(Date.parse(at)) ? ` on ${formatDate(at)}` : '';

/** The nodes, status line and dialogs the parts of a named documents panel share. */
export function createNamedView(document) {
  const { element } = createElements(document);
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' });
  const view = {
    status,
    element,
    say(text) { status.textContent = text; },
    showError: error => showError(status, error, document),
    button: (label, onClick, attributes) => button(label, onClick, document, attributes),
    field: (label, attributes, tag) => field(label, { 'aria-label': label, ...attributes }, document, tag),
    row(...children) {
      const node = element('div', null, { className: 'fk-connect-actions' });
      node.append(...children);
      return node;
    },
    lines(label, items) {
      const list = element('ul', null, { 'aria-label': label });
      list.append(...items.map(text => element('li', text)));
      return list;
    },
    /** An alert the person must dismiss, over everything else. */
    alert(title, id) {
      const alert = createDialog(title, { document, id, onClose: () => setTimeout(() => alert.destroy()) });
      alert.dialog.setAttribute('role', 'alertdialog');
      alert.dialog.classList.add('fk-named-alert');
      return alert;
    },
  };
  return Object.freeze(view);
}
