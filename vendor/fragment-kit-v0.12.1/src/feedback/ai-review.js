import { formatBytes } from '../core/bytes.js';
import { plural } from '../ui/words.js';

/** Cards for what an AI said about a report: a completeness check, or a proposed rewrite. */
export function createReviewCards({ element, button }) {
  const meta = text => element('p', text, { className: 'fk-entry-meta' });
  const cardTitled = title => {
    const card = element('div', null, { className: 'fk-entry' });
    card.append(element('strong', title));
    return card;
  };
  function question({ question: text, reason, placeholder }, onAnswer) {
    const item = element('div', null, { className: 'fk-feedback-qa-item' });
    const answer = element('textarea', null, {
      rows: '2', placeholder: placeholder || 'Your answer (optional)', 'data-question': text, 'aria-label': text,
    });
    answer.oninput = onAnswer;
    item.append(element('p', text), ...(reason ? [meta(reason)] : []), answer);
    return item;
  }
  return Object.freeze({
    analysis({ completeness, missingContext, privacyWarnings, questions }, onAnswer) {
      const card = cardTitled(completeness === 'ready' ? 'AI check: looks ready to export' : 'AI check: additional details would help');
      if (missingContext.length) card.append(meta(`Missing context: ${missingContext.join('; ')}`));
      for (const { location, reason, excerpt } of privacyWarnings) {
        card.append(meta(`Privacy warning (${location}): ${reason}${excerpt ? ` — "${excerpt}"` : ''}`));
      }
      card.append(...questions.map(item => question(item, onAnswer)));
      return card;
    },
    proposal({ proposal, stats }, { onApply, onDismiss }) {
      const card = cardTitled('AI optimization proposal (review before applying)');
      card.append(element('p', `Proposed title: ${proposal.title || '(unchanged)'}`));
      if (proposal.summary) card.append(meta(`Proposed summary: ${proposal.summary}`));
      card.append(meta([
        `Logs: ${stats.logsBefore} → ${stats.logsAfter} (${stats.logsPruned} pruned)`,
        stats.redactionsApplied ? plural(stats.redactionsApplied, 'redaction') : null,
        stats.bytesSaved > 0 ? `saves ${formatBytes(stats.bytesSaved)}` : null,
      ].filter(Boolean).join(' · ')));
      if (proposal.prunedReason) card.append(meta(`Pruning note: ${proposal.prunedReason}`));
      if (proposal.documentReason) card.append(meta(`Document note: ${proposal.documentReason}`));
      const apply = button('Apply AI suggestions', 'feedback-ai-apply'), dismiss = button('Dismiss');
      apply.onclick = onApply;
      dismiss.onclick = onDismiss;
      const actions = element('div', null, { className: 'fk-entry-actions' });
      actions.append(apply, dismiss);
      card.append(actions);
      return card;
    },
  });
}
