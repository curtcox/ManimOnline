import { isCID } from '../core/cid.js';
import { HASHBIN_CONTENT_BASE } from '../core/config.js';
import { ReportError, formatReportMarkdown } from './schema.js';
import { buildReportZip, reportBaseName, reportZipFileName } from './zip.js';
import { CREDENTIAL_HEADER, EMAIL, HEADER_NAME, REPO, isSecureURL } from '../core/validate.js';
import { FORMATS } from '../core/formats.js';

export { buildReportZip, reportZipFileName };

/** The report's link on the 256t content origin: `contentBase` is the app's `config.hashbin.contentBase` (default 256t.us). */
export function report256tUrl(cid, { contentBase } = {}) {
  if (!isCID(cid)) throw new ReportError('invalid', 'Invalid 256t CID.');
  return `${contentBase ?? HASHBIN_CONTENT_BASE}${cid}`;
}

/** Build a direct shareable app link that opens the built-in Report Viewer for a verified 256t report CID. */
export function reportViewerUrl(cid, { baseUrl = globalThis.location?.href ?? '' } = {}) {
  if (!isCID(cid)) throw new ReportError('invalid', 'Invalid 256t CID.');
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) throw new ReportError('invalid', 'A valid HTTP(S) base URL is required.');
  let url;
  try {
    url = new URL(baseUrl);
  } catch { throw new ReportError('invalid', 'A valid HTTP(S) base URL is required.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ReportError('invalid', 'A valid HTTP(S) base URL is required.');
  }
  url.search = '';
  url.hash = '';
  url.searchParams.set('report', cid);
  return url.href;
}

export const reportFileName = (report, cid = null) => `${reportBaseName(report, cid)}.json`;

/** Build a pre-filled GitHub New Issue URL using config.repo and optional 256t CID. */
export function githubIssueUrl(report, { cid = null, contentBase, repo = report.app?.repo, labels = null, maxUrlLength = 6000 } = {}) {
  if (typeof repo !== 'string' || !REPO.test(repo)) throw new ReportError('invalid', 'A valid GitHub repository (owner/repo) is required.');
  const base = `https://github.com/${repo}/issues/new`;
  const kindLabel = report.kind === 'feature' ? 'enhancement' : 'bug';
  const labelList = Array.isArray(labels) && labels.length ? labels.join(',') : kindLabel;
  const title = report.title || (report.kind === 'feature' ? 'Feature request' : 'Bug report');

  let body = formatReportMarkdown(report, { cid, contentBase, maxLogLines: cid ? 12 : 25 });
  const build = text => {
    const params = new URLSearchParams({ title, labels: labelList, body: text });
    return `${base}?${params.toString()}`;
  };
  let url = build(body);
  if (url.length > maxUrlLength) {
    // Keep the top (256t CID link + metadata + summary + notes) intact and trim tail cleanly.
    const note = cid && isCID(cid)
      ? `\n\n…*(truncated to fit URL; full context, logs, and screenshots are in ${report256tUrl(cid, { contentBase })})*`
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
export function mailtoUrl(report, { cid = null, contentBase, to = '', maxUrlLength = 2000 } = {}) {
  const recipient = String(to ?? '').trim();
  if (recipient && !EMAIL.test(recipient)) throw new ReportError('invalid', 'Invalid recipient email address.');
  const appName = report.app?.name || report.app?.slug || 'App';
  const kindLabel = report.kind === 'feature' ? 'Feature' : 'Bug';
  const subject = `[${appName} ${kindLabel}] ${report.title || 'Report'}`.slice(0, 160);
  const bodyFull = formatReportMarkdown(report, { cid, contentBase, maxLogLines: 10 });
  const build = body => `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  let url = build(bodyFull);
  if (url.length > maxUrlLength) {
    const suffix = cid && isCID(cid) ? `\n\nFull report: ${report256tUrl(cid, { contentBase })}` : '\n\n(Attach exported .fk-report.json for full details.)';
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
export function buildSubethaReportPayload(report, { cid = null, contentBase } = {}) {
  const appName = report.app?.name || report.app?.slug || 'App';
  const kind = report.kind === 'feature' ? 'Feature' : 'Bug';
  const title = `[${appName} ${kind}] ${report.title || 'Report'}`.slice(0, 256);
  const parts = [];
  if (cid && isCID(cid)) parts.push(`256t: ${report256tUrl(cid, { contentBase })}`);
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

export async function quoteSubethaReport({ services, topic, report, cid = null, contentBase }) {
  if (!services?.available || !services.subetha) throw new ReportError('unsupported', 'Subetha service is unavailable on this deployment.');
  const payload = buildSubethaReportPayload(report, { cid, contentBase });
  const quote = await services.quote('subetha.send', topic, payload);
  return { quote, payload };
}

export async function sendSubethaReport({ services, topic, report, cid = null, contentBase, confirmedCost, signal } = {}) {
  if (!services?.available || !services.subetha) throw new ReportError('unsupported', 'Subetha service is unavailable on this deployment.');
  const payload = buildSubethaReportPayload(report, { cid, contentBase });
  return services.subetha.send(topic, payload, { confirmedCost, signal });
}

/** Share via Web Share API (256t URL and/or report JSON File when supported). */
export async function shareReport(report, { cid = null, contentBase, payload = null, fileName = null, navigator: nav = globalThis.navigator } = {}) {
  if (typeof nav?.share !== 'function') throw new ReportError('unsupported', 'Web Share is unavailable in this browser.');
  const title = report.title || (report.kind === 'feature' ? 'Feature request' : 'Bug report');
  const text = report.summary || report.notes?.slice(0, 400) || title;
  const shareData = { title, text, ...(cid && isCID(cid) ? { url: report256tUrl(cid, { contentBase }) } : {}) };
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

export async function copyReportMarkdown(report, { cid = null, contentBase, clipboard = globalThis.navigator?.clipboard } = {}) {
  if (!clipboard?.writeText) throw new ReportError('unsupported', 'Clipboard copy is unavailable in this browser.');
  await clipboard.writeText(formatReportMarkdown(report, { cid, contentBase }));
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Render a safely escaped HTML summary of a report suitable for rich clipboard copy. */
export function formatReportHtml(report, { cid = null, contentBase, viewerUrl = null } = {}) {
  const kindLabel = report.kind === 'feature' ? 'Feature Request' : 'Bug Report';
  const parts = [`<h1>[${escapeHtml(kindLabel)}] ${escapeHtml(report.title || 'Untitled report')}</h1>`, '<ul>'];
  if (cid && isCID(cid)) {
    const href = report256tUrl(cid, { contentBase });
    parts.push(`<li><strong>256t Report Bundle:</strong> <a href="${escapeHtml(href)}">${escapeHtml(href)}</a></li>`);
  }
  if (viewerUrl) {
    parts.push(`<li><strong>Inspect in App:</strong> <a href="${escapeHtml(viewerUrl)}">${escapeHtml(viewerUrl)}</a></li>`);
  }
  if (report.app?.name || report.app?.slug) {
    const appParts = [
      report.app.name || report.app.slug, report.app.appVersion ? `app ${report.app.appVersion}` : '',
      report.app.kitVersion ? `fragment-kit ${report.app.kitVersion}` : '',
    ].filter(Boolean);
    parts.push(`<li><strong>App:</strong> ${escapeHtml(appParts.join(' · '))}</li>`);
  }
  parts.push(`<li><strong>Created:</strong> ${escapeHtml(report.createdAt)}</li>`);
  if (report.screenshots?.length) parts.push(`<li><strong>Screenshots:</strong> ${report.screenshots.length}</li>`);
  if (report.logs?.length) parts.push(`<li><strong>Console/Error logs:</strong> ${report.logs.length} entries</li>`);
  parts.push('</ul>');
  if (report.summary) parts.push(`<h2>Summary</h2><p>${escapeHtml(report.summary)}</p>`);
  if (report.notes) parts.push(`<h2>Notes</h2><pre>${escapeHtml(report.notes)}</pre>`);
  if (report.details && Object.keys(report.details).length) {
    parts.push('<h2>Details</h2>');
    for (const [k, v] of Object.entries(report.details)) {
      if (v) parts.push(`<p><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</p>`);
    }
  }
  return parts.join('\n');
}

/** Copy both escaped HTML and plain Markdown to the clipboard (falls back to plain Markdown). */
export async function copyReportRich(report, {
  cid = null,
  contentBase,
  viewerUrl = null,
  clipboard = globalThis.navigator?.clipboard,
  ClipboardItem: ItemCtor = globalThis.ClipboardItem,
} = {}) {
  const markdown = formatReportMarkdown(report, { cid, contentBase });
  if (clipboard?.write && typeof ItemCtor === 'function') {
    const html = formatReportHtml(report, { cid, contentBase, viewerUrl });
    try {
      await clipboard.write([new ItemCtor({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([markdown], { type: 'text/plain' }),
      })]);
      return { mode: 'rich' };
    } catch { /* fall back to plain text below */ }
  }
  if (!clipboard?.writeText) throw new ReportError('unsupported', 'Clipboard copy is unavailable in this browser.');
  await clipboard.writeText(markdown);
  return { mode: 'text' };
}

/** Copy report Markdown and open GitHub Gist in a new tab with no credentials held on this origin. */
export async function openGitHubGist(report, {
  cid = null,
  contentBase,
  clipboard = globalThis.navigator?.clipboard,
  window: win = globalThis.window,
} = {}) {
  let copied = false;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(formatReportMarkdown(report, { cid, contentBase }));
      copied = true;
    } catch { /* best-effort copy */ }
  }
  win?.open?.('https://gist.github.com/', '_blank', 'noopener,noreferrer');
  return { copied, url: 'https://gist.github.com/' };
}

/**
 * Submit a report bundle to an app-configured HTTPS intake webhook (or HTTP loopback for dev).
 * Never sends browser credentials or secret headers, and never echoes response bodies on error.
 */
export async function submitReportWebhook(urlInput, {
  report,
  cid = null,
  contentBase,
  headers = {},
  fetchSource = (...args) => globalThis.fetch(...args),
  signal,
} = {}) {
  let url;
  try {
    url = new URL(urlInput);
  } catch { throw new ReportError('invalid', 'Invalid report endpoint URL.'); }
  if (url.username || url.password || url.hash || !isSecureURL(url)) {
    throw new ReportError('invalid', 'Report endpoint must be HTTPS (or HTTP loopback for development) with no credentials or fragment.');
  }
  const safeHeaders = { 'Content-Type': 'application/json' };
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (typeof v !== 'string' || !HEADER_NAME.test(k)) throw new ReportError('invalid', 'Invalid webhook header.');
    if (CREDENTIAL_HEADER.test(k)) throw new ReportError('invalid', 'Webhook headers must not carry credentials.');
    safeHeaders[k] = v;
  }
  const body = JSON.stringify({
    format: FORMATS.reportSubmission,
    version: 1,
    cid: cid && isCID(cid) ? cid : null,
    url: cid && isCID(cid) ? report256tUrl(cid, { contentBase }) : null,
    report,
    markdown: formatReportMarkdown(report, { cid, contentBase }),
  });
  const response = await fetchSource(url.href, {
    method: 'POST',
    headers: safeHeaders,
    body,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (!response.ok) throw new ReportError('network', `Report endpoint rejected submission (HTTP ${response.status}).`);
  return { ok: true, status: response.status, origin: url.origin };
}
