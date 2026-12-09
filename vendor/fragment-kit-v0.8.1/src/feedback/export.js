import { isCID } from '../core/cid.js';
import { ReportError, formatReportMarkdown } from './schema.js';

const REPO = /^[\w.-]+\/[\w.-]+$/;

export function report256tUrl(cid) {
  if (!isCID(cid)) throw new ReportError('invalid', 'Invalid 256t CID.');
  return `https://256t.us/${cid}`;
}

export function reportFileName(report, cid = null) {
  const slug = (report.app?.slug || 'app').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const kind = report.kind === 'feature' ? 'feature' : 'bug';
  const suffix = cid && isCID(cid) ? `-${cid.slice(0, 12)}` : '';
  return `${slug}-${kind}${suffix}.fk-report.json`;
}

/** Build a pre-filled GitHub New Issue URL using config.repo and optional 256t CID. */
export function githubIssueUrl(report, { cid = null, repo = report.app?.repo, labels = null, maxUrlLength = 6000 } = {}) {
  if (typeof repo !== 'string' || !REPO.test(repo)) throw new ReportError('invalid', 'A valid GitHub repository (owner/repo) is required.');
  const base = `https://github.com/${repo}/issues/new`;
  const kindLabel = report.kind === 'feature' ? 'enhancement' : 'bug';
  const labelList = Array.isArray(labels) && labels.length ? labels.join(',') : kindLabel;
  const title = report.title || (report.kind === 'feature' ? 'Feature request' : 'Bug report');

  let body = formatReportMarkdown(report, { cid, maxLogLines: cid ? 12 : 25 });
  const build = text => {
    const params = new URLSearchParams({ title, labels: labelList, body: text });
    return `${base}?${params.toString()}`;
  };
  let url = build(body);
  if (url.length > maxUrlLength) {
    // Keep the top (256t CID link + metadata + summary + notes) intact and trim tail cleanly.
    const note = cid && isCID(cid)
      ? `\n\n…*(truncated to fit URL; full context, logs, and screenshots are in ${report256tUrl(cid)})*`
      : '\n\n…*(truncated to fit URL; attach the exported .fk-report.json file for full logs and screenshots)*';
    let low = 0, high = body.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (build(body.slice(0, mid) + note).length <= maxUrlLength) low = mid;
      else high = mid - 1;
    }
    url = build(body.slice(0, low) + note);
  }
  return url;
}

/** Build a bounded mailto: URL containing the 256t CID and concise report summary. */
export function mailtoUrl(report, { cid = null, to = '', maxUrlLength = 2000 } = {}) {
  const recipient = String(to ?? '').trim();
  if (recipient && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new ReportError('invalid', 'Invalid recipient email address.');
  const appName = report.app?.name || report.app?.slug || 'App';
  const kindLabel = report.kind === 'feature' ? 'Feature' : 'Bug';
  const subject = `[${appName} ${kindLabel}] ${report.title || 'Report'}`.slice(0, 160);
  const bodyFull = formatReportMarkdown(report, { cid, maxLogLines: 10 });
  const build = body => `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  let url = build(bodyFull);
  if (url.length > maxUrlLength) {
    const suffix = cid && isCID(cid) ? `\n\nFull report: ${report256tUrl(cid)}` : '\n\n(Attach exported .fk-report.json for full details.)';
    let low = 0, high = bodyFull.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (build(bodyFull.slice(0, mid) + suffix).length <= maxUrlLength) low = mid;
      else high = mid - 1;
    }
    url = build(bodyFull.slice(0, low) + suffix);
  }
  return url;
}

/** Build a compact, bounded Subetha notification payload referencing the 256t CID. */
export function buildSubethaReportPayload(report, { cid = null } = {}) {
  const appName = report.app?.name || report.app?.slug || 'App';
  const kind = report.kind === 'feature' ? 'Feature' : 'Bug';
  const title = `[${appName} ${kind}] ${report.title || 'Report'}`.slice(0, 256);
  const parts = [];
  if (cid && isCID(cid)) parts.push(`256t: ${report256tUrl(cid)}`);
  if (report.summary) parts.push(report.summary);
  else if (report.notes) parts.push(report.notes);
  if (report.app?.appVersion || report.app?.kitVersion) {
    parts.push(`Version: ${[report.app.appVersion, report.app.kitVersion ? `kit ${report.app.kitVersion}` : ''].filter(Boolean).join(' / ')}`);
  }
  if (report.screenshots?.length) parts.push(`Screenshots: ${report.screenshots.length}`);
  if (report.logs?.length) parts.push(`Logs: ${report.logs.length} entries`);
  const message = (parts.join('\n\n') || `${kind} report from ${appName}`).slice(0, 4096);
  return { title, message };
}

export async function quoteSubethaReport({ services, topic, report, cid = null }) {
  if (!services?.available || !services.subetha) throw new ReportError('unsupported', 'Subetha service is unavailable on this deployment.');
  const payload = buildSubethaReportPayload(report, { cid });
  const quote = await services.quote('subetha.send', topic, payload);
  return { quote, payload };
}

export async function sendSubethaReport({ services, topic, report, cid = null, confirmedCost, signal } = {}) {
  if (!services?.available || !services.subetha) throw new ReportError('unsupported', 'Subetha service is unavailable on this deployment.');
  const payload = buildSubethaReportPayload(report, { cid });
  return services.subetha.send(topic, payload, { confirmedCost, signal });
}

/** Share via Web Share API (256t URL and/or report JSON File when supported). */
export async function shareReport(report, { cid = null, payload = null, fileName = null, navigator: nav = globalThis.navigator } = {}) {
  if (typeof nav?.share !== 'function') throw new ReportError('unsupported', 'Web Share is unavailable in this browser.');
  const title = report.title || (report.kind === 'feature' ? 'Feature request' : 'Bug report');
  const text = report.summary || report.notes?.slice(0, 400) || title;
  const shareData = { title, text, ...(cid && isCID(cid) ? { url: report256tUrl(cid) } : {}) };
  if (payload && typeof File === 'function' && typeof nav.canShare === 'function') {
    const file = new File([payload], fileName ?? reportFileName(report, cid), { type: 'application/json' });
    if (nav.canShare({ files: [file] })) {
      await nav.share({ ...shareData, files: [file] });
      return { mode: 'file' };
    }
  }
  await nav.share(shareData);
  return { mode: cid ? 'link' : 'text' };
}

export async function copyReportJson(payload, { clipboard = globalThis.navigator?.clipboard } = {}) {
  if (!clipboard?.writeText) throw new ReportError('unsupported', 'Clipboard copy is unavailable in this browser.');
  await clipboard.writeText(payload);
}

export async function copyReportMarkdown(report, { cid = null, clipboard = globalThis.navigator?.clipboard } = {}) {
  if (!clipboard?.writeText) throw new ReportError('unsupported', 'Clipboard copy is unavailable in this browser.');
  await clipboard.writeText(formatReportMarkdown(report, { cid }));
}
