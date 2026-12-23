import { bytes as toBytes } from '../core/bytes.js';
import { normalizeReport } from './schema.js';

function replaceAllSafe(text, needles) {
  if (typeof text !== 'string' || !text || !needles.length) return { text, count: 0 };
  let out = text, count = 0;
  for (const needle of needles) {
    if (!needle || needle.length < 4) continue;
    const parts = out.split(needle);
    if (parts.length > 1) {
      count += parts.length - 1;
      out = parts.join('[REDACTED]');
    }
  }
  return { text: out, count };
}

/**
 * Pure explicit-apply transformation: takes the current report and a reviewed
 * AI optimization proposal and returns the normalized updated report plus savings stats.
 */
export function applyFeedbackOptimization(report, proposal) {
  const before = normalizeReport(report, { redact: true });
  const bytesBefore = toBytes(JSON.stringify(before)).byteLength;

  const logsBefore = before.logs.length;
  let logs = before.logs;
  if (Array.isArray(proposal.keepLogIndices)) {
    logs = proposal.keepLogIndices.filter(i => i >= 0 && i < logsBefore).map(i => ({ ...before.logs[i] }));
  }

  let screenshots = before.screenshots.map(s => ({ ...s }));
  if (Array.isArray(proposal.screenshotAdvice) && proposal.screenshotAdvice.length) {
    const adviceMap = new Map(proposal.screenshotAdvice.map(a => [a.id, a]));
    screenshots = screenshots.filter(s => adviceMap.get(s.id)?.keep !== false).map(s => {
      const adv = adviceMap.get(s.id);
      return adv?.caption !== undefined ? { ...s, caption: adv.caption } : s;
    });
  }

  const needles = Array.isArray(proposal.redactions) ? proposal.redactions : [];
  let redactionsApplied = 0;
  const redactField = val => {
    const r = replaceAllSafe(val, needles);
    redactionsApplied += r.count;
    return r.text;
  };

  const title = redactField(proposal.title || before.title);
  const summary = redactField(proposal.summary ?? before.summary ?? '');
  const notes = redactField(proposal.notes || before.notes);
  const details = {};
  const mergedDetails = { ...(before.details ?? {}), ...(proposal.details ?? {}) };
  for (const [k, v] of Object.entries(mergedDetails)) if (v) details[k] = redactField(v);

  logs = logs.map(entry => ({
    ...entry,
    message: redactField(entry.message),
    ...(entry.source ? { source: redactField(entry.source) } : {}),
  }));
  const qa = (before.qa ?? []).map(pair => ({
    question: redactField(pair.question),
    answer: redactField(pair.answer),
  }));

  let documentBlock = before.document;
  if (proposal.includeDocument === false) {
    documentBlock = { included: false };
  } else if (documentBlock?.included && documentBlock.envelope) {
    const redactedEnv = redactField(documentBlock.envelope);
    documentBlock = { ...documentBlock, envelope: redactedEnv, bytes: toBytes(redactedEnv).byteLength };
  }

  const redactions = {
    count: (before.redactions?.count ?? 0) + redactionsApplied,
    applied: [...new Set([...(before.redactions?.applied ?? []), ...(redactionsApplied > 0 ? ['ai-suggested'] : [])])],
  };

  const updated = normalizeReport({
    ...before,
    title,
    summary,
    notes,
    details,
    document: documentBlock,
    logs,
    screenshots,
    qa,
    ...(redactions.count > 0 ? { redactions } : {}),
  }, { redact: true });

  const bytesAfter = toBytes(JSON.stringify(updated)).byteLength;
  return Object.freeze({
    report: updated,
    stats: Object.freeze({
      logsBefore,
      logsAfter: updated.logs.length,
      logsPruned: logsBefore - updated.logs.length,
      screenshotsBefore: before.screenshots.length,
      screenshotsAfter: updated.screenshots.length,
      redactionsApplied,
      bytesBefore,
      bytesAfter,
      bytesSaved: bytesBefore - bytesAfter,
    }),
  });
}
