import { createElements } from '../../ui/dialog.js';

/** The area that shows a proposed change for the person to accept, refine, reject or try. Models' text stays text. */
export function createChangeReview({ type, attempt, say, onAccept, onRefine, onReject, document }) {
  const { element, button } = createElements(document);
  const area = element('div'), summary = element('p'), preview = element('div');
  const diff = element('pre', '', { className: 'fk-ai-diff', 'aria-label': 'Proposed changes' });
  const accept = button('Accept change', 'ai-accept'), refine = button('Refine'), reject = button('Reject');
  let proposal = null;
  area.append(summary, diff, preview, accept, refine, reject);
  accept.onclick = () => attempt(() => onAccept(proposal));
  refine.onclick = () => {
    if (proposal) onRefine(proposal);
  };
  reject.onclick = onReject;
  if (type.ai?.tryProposal) {
    const tryButton = button('Try proposal');
    tryButton.onclick = () => attempt(async () => {
      await type.ai.tryProposal(structuredClone(proposal.document));
      say('Proposal tried in the application sandbox. The editor has not changed.');
    });
    area.append(tryButton);
  }
  function clear() {
    proposal = null;
    area.hidden = true;
  }
  clear();
  return Object.freeze({
    area,
    clear,
    get pending() { return Boolean(proposal); },
    show(next) {
      proposal = next;
      preview.replaceChildren();
      type.ai?.renderProposal?.({ document: structuredClone(next.document), container: preview });
      summary.textContent = next.summary;
      diff.textContent = next.diff;
      area.hidden = false;
      say(next.stale ? 'Ready to review. The document has changed; acceptance will check the edits again.'
        : 'Ready to review. Your document has not changed.');
    },
  });
}
