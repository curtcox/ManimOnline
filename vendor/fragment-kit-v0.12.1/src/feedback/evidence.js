import { formatBytes } from '../core/bytes.js';
import { createDocuments } from '../core/envelope.js';
import { MAX_URL_CHARS } from '../core/limits.js';
import { plural } from '../ui/words.js';
import { reportSizeBreakdown } from './schema.js';

const LOG_CHOICES = [['all', 'All captured logs'], ['errors', 'Errors, warnings & network failures'], ['none', 'No console logs']];
const ERROR_LEVELS = ['error', 'warn', 'exception', 'rejection', 'network'];
const formatLog = ({ at, level, source, message }) => `${at} [${level.toUpperCase()}]${source ? ` [${source}]` : ''} ${message}`;

/** The part of the feedback panel that shows what goes along with the reader's words: document, logs and environment. */
export function createEvidence(context, { onChange, say }) {
  const { element, button, labelled } = context;
  const size = element('p', '', { className: 'fk-entry-meta', id: 'feedback-size' });

  const includeDocument = element('input', null, { type: 'checkbox', id: 'feedback-include-doc' });
  const includeLabel = labelled(includeDocument, 'Include current document snapshot');
  let documentChosen = false;

  const logRow = element('div', null, { className: 'fk-feedback-row' });
  const logFilter = element('select', null, { id: 'feedback-log-filter', 'aria-label': 'Console logs to include' });
  for (const [value, text] of LOG_CHOICES) logFilter.append(element('option', text, { value }));
  const resetLogs = button('Reset logs', 'feedback-logs-reset');
  logRow.append(logFilter, resetLogs);

  const disclosure = (summary, id) => {
    const details = element('details', null), preview = element('pre', '', { id });
    details.append(summary, preview);
    return { details, preview };
  };
  const logsSummary = element('summary', 'Captured console & error logs (0)');
  const logs = disclosure(logsSummary, 'feedback-logs-preview');
  const environment = disclosure(element('summary', 'Version & environment info'), 'feedback-env-preview');

  // The logs an accepted AI proposal kept, until the reader changes the filter or resets them.
  let keptLogs = null;
  resetLogs.hidden = true;
  includeDocument.onchange = () => {
    documentChosen = true;
    onChange();
  };
  logFilter.onchange = resetLogs.onclick = () => {
    keptLogs = null;
    onChange();
  };

  function readDocument() {
    const snapshotSource = context.snapshotSource();
    if (!includeDocument.checked || !snapshotSource) return { included: false };
    try {
      const snapshot = snapshotSource(), type = context.type();
      const envelope = type ? createDocuments(type, context.config().maxBytes).serialize(snapshot) : JSON.stringify(snapshot);
      const cid = context.options.getDocumentCid?.() ?? null;
      const url = context.urlState()?.build(snapshot).href ?? null;
      return { included: true, envelope, ...(cid ? { cid } : {}), ...(url && url.length <= MAX_URL_CHARS ? { url } : {}) };
    } catch (error) {
      say(`Document snapshot skipped: ${error.message}`);
      return { included: false };
    }
  }
  function readLogs() {
    if (keptLogs !== null) return keptLogs;
    const collector = context.collector();
    if (!collector || logFilter.value === 'none') return [];
    return logFilter.value === 'errors' ? collector.entries({ levels: ERROR_LEVELS }) : collector.entries();
  }

  return Object.freeze({
    elements: [size, includeLabel, logRow, logs.details, environment.details],
    /** Follows what the app offers now. */
    sync() {
      const available = Boolean(context.snapshotSource());
      includeLabel.hidden = !available;
      if (available && !documentChosen) includeDocument.checked = true;
    },
    read() {
      const redactions = logFilter.value === 'none' ? null : context.collector()?.redactions?.();
      return { document: readDocument(), logs: readLogs(), ...(redactions?.count ? { redactions } : {}) };
    },
    show(report) {
      const { total, sections } = reportSizeBreakdown(report), redacted = report.redactions?.count;
      size.textContent = [
        `Bundle: ${formatBytes(total)}`,
        report.document.included ? `doc ${formatBytes(sections.document)}` : null,
        `logs ${report.logs.length} (${formatBytes(sections.logs)})`,
        `screenshots ${report.screenshots.length} (${formatBytes(sections.screenshots)})`,
        redacted ? `auto-redacted ${plural(redacted, 'secret')}` : null,
      ].filter(Boolean).join(' · ');
      logsSummary.textContent = `Captured console & error logs (${report.logs.length}${keptLogs !== null ? ', AI-pruned' : ''})`;
      logs.preview.textContent = report.logs.map(formatLog).join('\n') || 'No logs captured.';
      const { app, environment: details, extra } = report;
      environment.preview.textContent = JSON.stringify({ app, environment: details, ...(extra !== undefined ? { extra } : {}) }, null, 2);
      resetLogs.hidden = keptLogs === null;
    },
    showProblem(message) { size.textContent = message; },
    capture: () => ({ includeDocument: includeDocument.checked, keptLogs: structuredClone(keptLogs) }),
    restore(state) {
      includeDocument.checked = state.includeDocument;
      keptLogs = state.keptLogs;
    },
    /** An error rarely needs the document, and reports may be public: leave it out unless the reader chose. */
    preferErrors() {
      if (!documentChosen) includeDocument.checked = false;
      documentChosen = true;
      if (logFilter.value === 'none') logFilter.value = 'errors';
    },
  });
}
