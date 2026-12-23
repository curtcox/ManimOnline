import { element } from '../../ui/dialog.js';
import { button } from './common.js';
import { p2pmfaCID } from '../p2pmfa.js';

/**
 * Beside a loaded document: "Check who sent this" (P2PMFA check enabled, a full CID) and, for a link that carries a
 * signature, a notice that only P2PMFA can verify it, with "Verify in P2PMFA". Never says "verified": the result stays
 * on app.p2pmfa.org. Renders nothing when neither applies. `intent` is what `urlState.parse` returned.
 */
export function createP2pmfaNotice({ handoffs, intent, cid = intent?.cid, container, document = globalThis.document }) {
  const section = element('section', null, { className: 'fk-p2pmfa', 'aria-label': 'P2PMFA' }, document);
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' }, document);
  const run = action => {
    try {
      action();
      status.textContent = `Opened ${new URL(handoffs.origin).host} in a new tab.`;
    } catch (error) { status.textContent = error.message; }
  };
  const signature = intent?.signature?.scheme === 'p2pmfa-link-1' ? intent.signature.token : null;
  if (signature) {
    section.append(element('p', 'This link carries a P2PMFA signature. This app has not checked it; only P2PMFA can verify it.', {}, document));
    if (handoffs.enabled.signedLinks && p2pmfaCID(cid)) section.append(button('Verify in P2PMFA', () => run(() => handoffs.verify(cid, signature)), document));
    else section.append(element('p', 'Open P2PMFA yourself to verify it.', {}, document));
  }
  if (handoffs.enabled.check && p2pmfaCID(cid)) section.append(button('Check who sent this', () => run(() => handoffs.check(cid)), document));
  if (!section.childNodes.length) return { section: null, destroy() {} };
  section.append(status);
  container.append(section);
  return { section, destroy() {
    section.remove();
  } };
}
