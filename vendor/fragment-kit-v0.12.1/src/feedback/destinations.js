import { formatBytes } from '../core/bytes.js';
import { download } from '../ui/dialog.js';
import { createPublish, createSubethaSend, createWebhookSend } from './confirmed-sends.js';
import {
  buildReportZip, copyReportJson, copyReportMarkdown, copyReportRich, githubIssueUrl, mailtoUrl, openGitHubGist, report256tUrl,
  reportFileName, reportViewerUrl, shareReport,
} from './export.js';
import { createReportQr } from './report-qr.js';
import { serializeReport } from './schema.js';

/** The part of the feedback panel that saves, copies, opens and sends the report. */
export function createDestinations(context, { buildDraft, screenshots, openViewer, status }) {
  const { element, button, window: win, navigator: nav } = context;
  const say = text => {
    status.textContent = text;
  };
  const section = element('div', null, { className: 'fk-feedback-section' });
  const published = element('div', null, { className: 'fk-feedback-published', id: 'feedback-published' });
  let publishedCid = null;

  const maxBytes = () => context.config().maxBytes;
  const prepare = async () => serializeReport(buildDraft(), { maxBytes: maxBytes() });
  const links = () => ({ cid: publishedCid, contentBase: context.contentBase() });
  const openTab = href => win?.open?.(href, '_blank', 'noopener,noreferrer');
  /** The link that opens a published report in this app, or null when the app has no web address. */
  function viewerLink(cid) {
    try {
      return reportViewerUrl(cid, { baseUrl: context.baseUrl() });
    } catch { return null; }
  }

  /** A button that does one thing with the report, then says what `action` returns. */
  function destination(text, id, action) {
    const node = button(text, id);
    node.onclick = async () => {
      try {
        const message = await action(await prepare());
        if (message) say(message);
      } catch (error) { say(error.message); }
    };
    return node;
  }
  const copyMarkdown = destination('Copy Markdown', 'feedback-copy-md', async ({ report }) => {
    await copyReportMarkdown(report, { ...links(), clipboard: nav?.clipboard });
    return 'Markdown report copied to clipboard.';
  });
  const copyRich = destination('Copy rich summary', 'feedback-copy-rich', async ({ report }) => {
    const { mode } = await copyReportRich(report, { ...links(), viewerUrl: publishedCid ? viewerLink(publishedCid) : null, clipboard: nav?.clipboard });
    return mode === 'rich' ? 'Rich HTML & Markdown summary copied.' : 'Markdown summary copied.';
  });
  const copyJson = destination('Copy JSON', 'feedback-copy-json', async ({ payload, bytes, cid }) => {
    await copyReportJson(payload, { clipboard: nav?.clipboard });
    return `Full report JSON copied (${formatBytes(bytes)}, CID ${cid.slice(0, 14)}…).`;
  });
  const downloadZip = destination('Download ZIP', 'feedback-download-zip', ({ report, payload, cid }) => {
    const zip = buildReportZip(report, { ...links(), cid: publishedCid ?? cid, payload, maxBytes: maxBytes() });
    download(new Blob([zip.bytes], { type: 'application/zip' }), zip.fileName);
    return `Downloaded ${zip.fileName} (${formatBytes(zip.bytes.byteLength)}, ${zip.files.length} files).`;
  });
  const downloadJson = destination('Download JSON', 'feedback-download', ({ report, payload, bytes, cid }) => {
    const name = reportFileName(report, cid);
    download(new Blob([payload], { type: 'application/json' }), name);
    return `Downloaded ${name} (${formatBytes(bytes)}).`;
  });
  const github = destination('Open GitHub Issue ↗', 'feedback-github', ({ report }) => {
    openTab(githubIssueUrl(report, { ...links(), repo: context.config().repo }));
    return publishedCid ? 'Opened GitHub Issue with 256t report link.'
      : 'Opened GitHub Issue (tip: publish to 256t or attach the ZIP/JSON file for full logs & screenshots).';
  });
  const gist = destination('Open GitHub Gist ↗', 'feedback-gist', async ({ report }) => {
    const { copied } = await openGitHubGist(report, { ...links(), clipboard: nav?.clipboard, window: win });
    return copied ? 'Markdown copied and opened GitHub Gist in a new tab.' : 'Opened GitHub Gist in a new tab.';
  });
  const share = destination('Share…', 'feedback-webshare', async ({ report, payload, cid }) => {
    try {
      const { mode } = await shareReport(report, { ...links(), payload, fileName: reportFileName(report, cid), navigator: nav });
      return `Shared report (${mode}).`;
    } catch (error) {
      if (error?.name === 'AbortError') return null; // The reader closed the share sheet.
      throw error;
    }
  });
  share.hidden = typeof nav?.share !== 'function';
  const email = destination('Email (mailto:)', 'feedback-mailto', ({ report }) => {
    openTab(mailtoUrl(report, { ...links(), to: context.supportEmail() }));
    return 'Opened email draft.';
  });

  const sends = { prepare, say, links };
  const publish = createPublish(context, { prepare, say, onPublished });
  const subetha = createSubethaSend(context, sends), webhook = createWebhookSend(context, sends);
  const confirmed = [publish, subetha, webhook];
  const qr = createReportQr(context, { buildDraft, screenshots, say });
  const viewer = button('Inspect / Receive report…', 'feedback-open-viewer');
  viewer.onclick = openViewer;

  const buttons = element('div', null, { className: 'fk-feedback-row' });
  buttons.append(publish.button, copyMarkdown, copyRich, copyJson, qr.button, downloadZip, downloadJson, github, gist, share, email,
    subetha.button, webhook.button, viewer);
  section.append(element('h3', 'Save & share report'), buttons, published, status, qr.area);

  function copyLink(text, id, url, done) {
    const copy = button(text, id);
    copy.onclick = () => nav?.clipboard?.writeText(url).then(() => say(done), error => say(error.message));
    return copy;
  }
  function showPublished(cid) {
    publishedCid = cid;
    published.replaceChildren();
    if (!cid) return;
    const url = report256tUrl(cid, { contentBase: context.contentBase() }), viewerUrl = viewerLink(cid);
    published.append(element('strong', 'Saved to 256t: '), element('a', url, { href: url, target: '_blank', rel: 'noopener noreferrer' }),
      copyLink('Copy 256t link', null, url, '256t link copied.'));
    if (viewerUrl) published.append(copyLink('Copy viewer link', 'feedback-copy-viewer-link', viewerUrl, 'App report-viewer link copied.'));
  }
  /** Nothing prepared earlier may be sent now: the report, or what a message can link to, has changed. */
  function disarm() {
    for (const send of confirmed) send.reset();
  }
  function onPublished(cid) {
    if (cid) showPublished(cid);
    disarm();
  }

  return Object.freeze({
    section,
    refreshQr: qr.refresh,
    showPublished,
    disarm,
    hasIssues: () => !github.hidden,
    /** Follows what the app offers now. */
    sync() {
      for (const send of confirmed) send.sync();
      github.hidden = !context.config().repo;
    },
    close() {
      qr.stop();
      disarm();
    },
    destroy: qr.destroy,
  });
}
