import { createDialog, element, download } from '../ui/dialog.js';
import { bounded, MAX_BYTES } from '../core/bytes.js';
import { cid as parseCid, computeCID, isCID } from '../core/cid.js';
import { loadContent } from '../core/content.js';
import { createDocuments } from '../core/envelope.js';
import { QrScanner } from '../qr/scan.js';
import { createQrSequenceReceiver } from '../qr/sequence.js';
import { parseReportBundle, formatReportMarkdown, decodeBase64Bytes } from './schema.js';
import { report256tUrl, reportFileName, githubIssueUrl, copyReportMarkdown } from './export.js';

const formatBytes = size => size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1024 / 1024).toFixed(1)} MiB`;

/**
 * Built-in Report Viewer & QR Sequence Receiver.
 * Loads a report from a 256t CID/link, pasted JSON, local file, or scanned QR code sequence,
 * verifies its CID and schema, renders everything safely as text/images, and lets users
 * reproduce the captured document or publish a QR-received report to HashBin.
 */
export function createReportViewer({
  config = {},
  type = null,
  store = null,
  scanner = null,
  getSnapshot = null,
  onOpenDocument = null,
  fetchSource = (...args) => globalThis.fetch(...args),
  maxBytes = config.maxBytes ?? MAX_BYTES,
  document: doc = globalThis.document,
  navigator: nav = globalThis.navigator,
} = {}) {
  const qrScanner = scanner ?? new QrScanner({ document: doc, navigator: nav });
  const receiver = createQrSequenceReceiver({ maxBytes });
  let cameraController = null, revision = 0, currentReport = null, currentPayload = null, currentCid = null, publishing = false;

  const stopCamera = () => {
    cameraController?.abort();
    cameraController = null;
    video.hidden = true;
    stopCamBtn.hidden = true;
  };

  const ui = createDialog('Inspect / receive report', {
    id: 'feedback-viewer-dialog',
    document: doc,
    onClose: () => { stopCamera(); revision++; },
  });

  const intro = element('p', 'Load a report from a 256t link/CID, pasted JSON, local file, or visible QR code sequence. Reports are verified before display and never execute code.', { className: 'fk-entry-meta' }, doc);

  // Source controls
  const sourceBox = element('div', null, { className: 'fk-feedback-section' }, doc);
  const cidRow = element('div', null, { className: 'fk-feedback-row' }, doc);
  const cidInput = element('input', null, { type: 'text', id: 'feedback-viewer-cid', placeholder: '256t CID or https://256t.us/… link', 'aria-label': 'Report 256t CID or link' }, doc);
  const loadCidBtn = element('button', 'Load CID', { type: 'button', id: 'feedback-viewer-load-cid' }, doc);
  cidRow.append(cidInput, loadCidBtn);

  const fileRow = element('div', null, { className: 'fk-feedback-row' }, doc);
  const jsonFile = element('input', null, { type: 'file', accept: '.json,application/json', id: 'feedback-viewer-file', 'aria-label': 'Open report JSON file' }, doc);
  const jsonFileLabel = element('label', 'Open report file', {}, doc); jsonFileLabel.append(jsonFile);
  const qrCamBtn = element('button', 'Scan QR sequence', { type: 'button', id: 'feedback-viewer-qr-scan' }, doc);
  const stopCamBtn = element('button', 'Stop camera', { type: 'button' }, doc); stopCamBtn.hidden = true;
  const qrImages = element('input', null, { type: 'file', accept: 'image/*', multiple: true, id: 'feedback-viewer-qr-images', 'aria-label': 'Open QR sequence images' }, doc);
  const qrImagesLabel = element('label', 'Open QR image(s)', {}, doc); qrImagesLabel.append(qrImages);
  const resetQrBtn = element('button', 'Reset QR scan', { type: 'button' }, doc); resetQrBtn.hidden = true;
  fileRow.append(jsonFileLabel, qrCamBtn, stopCamBtn, qrImagesLabel, resetQrBtn);

  const pasteDetails = element('details', null, {}, doc);
  const pasteArea = element('textarea', null, { id: 'feedback-viewer-paste', rows: '4', placeholder: 'Paste report JSON or a QR sequence frame (FKQR1:…)', 'aria-label': 'Paste report JSON or QR frame' }, doc);
  const pasteBtn = element('button', 'Load pasted text', { type: 'button', id: 'feedback-viewer-load-paste' }, doc);
  pasteDetails.append(element('summary', 'Paste report JSON or QR frame', {}, doc), pasteArea, pasteBtn);

  const video = element('video', null, { 'aria-label': 'QR sequence camera preview' }, doc); video.hidden = true;
  const status = element('p', '', { role: 'status', id: 'feedback-viewer-status' }, doc);
  const qrProgress = element('p', '', { className: 'fk-entry-meta', id: 'feedback-viewer-qr-progress' }, doc);
  sourceBox.append(cidRow, fileRow, pasteDetails, video, qrProgress, status);

  // Rendered report output
  const output = element('div', null, { className: 'fk-feedback-viewer-output', id: 'feedback-viewer-output' }, doc);
  ui.body.append(intro, sourceBox, output);

  function setStatus(msg) { status.textContent = msg; }

  async function displayPayload(payloadInput, { expectedCid = null } = {}) {
    const rawText = typeof payloadInput === 'string' ? payloadInput : new TextDecoder('utf-8', { fatal: true }).decode(bounded(payloadInput, maxBytes));
    const report = parseReportBundle(rawText, { maxBytes });
    const computed = await computeCID(rawText);
    if (expectedCid && computed !== expectedCid) throw new Error('Report bytes do not match the expected CID.');
    currentReport = report;
    currentPayload = rawText;
    currentCid = computed;
    renderReport(report, computed, rawText);
    setStatus(`Verified report (${formatBytes(new TextEncoder().encode(rawText).byteLength)}, CID ${computed.slice(0, 14)}…).`);
    return { report, cid: computed, payload: rawText };
  }

  async function handleQrFrameText(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return false;
    // Allow scanning a single 256t CID directly as well.
    const directCid = parseCid(trimmed, config.allowedHosts ?? ['hashbin.org', '256t.us']);
    if (directCid && !trimmed.startsWith('FKQR1:')) {
      await loadByCid(directCid);
      return true;
    }
    const step = receiver.add(trimmed);
    resetQrBtn.hidden = step.total === 0;
    if (!step.accepted && !step.duplicate) {
      setStatus(step.reason || 'Unrecognized QR frame.');
      return false;
    }
    const missingText = step.missing.length ? ` · missing: ${step.missing.slice(0, 12).join(', ')}${step.missing.length > 12 ? '…' : ''}` : '';
    qrProgress.textContent = `QR sequence: ${step.received} of ${step.total} frames${missingText}`;
    if (step.complete) {
      stopCamera();
      setStatus('All QR frames received. Verifying CID…');
      const assembled = await receiver.assemble();
      await displayPayload(assembled.bytes, { expectedCid: assembled.cid });
      receiver.reset();
      resetQrBtn.hidden = true;
      return true;
    }
    return false;
  }

  async function loadByCid(input) {
    const value = parseCid(input, config.allowedHosts ?? ['hashbin.org', '256t.us']) ?? (isCID(String(input).trim()) ? String(input).trim() : null);
    if (!value) { setStatus('Enter a valid 256t CID or https://256t.us/… link.'); return; }
    const current = ++revision;
    setStatus('Loading and verifying report from 256t…');
    try {
      const content = await loadContent(value, { maxBytes, fetchSource, selfHosted: config.selfHosted });
      if (current !== revision) return;
      await displayPayload(content, { expectedCid: value });
    } catch (error) {
      if (current === revision) setStatus(error.message);
    }
  }

  function renderReport(report, cidValue, payloadText) {
    output.replaceChildren();
    const header = element('div', null, { className: 'fk-entry' }, doc);
    const titleRow = element('div', null, { className: 'fk-entry-title' }, doc);
    titleRow.append(
      element('span', report.kind === 'feature' ? 'Feature request' : 'Bug report', { className: 'fk-badge' }, doc),
      element('strong', report.title || 'Untitled report', {}, doc)
    );
    header.append(titleRow);
    const metaParts = [
      report.app?.name || report.app?.slug || null,
      report.app?.appVersion ? `app ${report.app.appVersion}` : null,
      report.app?.kitVersion ? `kit ${report.app.kitVersion}` : null,
      report.createdAt,
    ].filter(Boolean);
    header.append(element('p', metaParts.join(' · '), { className: 'fk-entry-meta' }, doc));
    const cidLine = element('p', '', { className: 'fk-entry-meta' }, doc);
    cidLine.append(
      doc.createTextNode('256t CID: '),
      element('a', cidValue, { href: report256tUrl(cidValue), target: '_blank', rel: 'noopener noreferrer' }, doc)
    );
    header.append(cidLine);

    // Actions row
    const actions = element('div', null, { className: 'fk-entry-actions' }, doc);
    if (onOpenDocument && type && report.document?.included && report.document.envelope) {
      const openDocBtn = element('button', 'Open captured document in app', { type: 'button', id: 'feedback-viewer-open-doc' }, doc);
      openDocBtn.onclick = async () => {
        try {
          const docs = createDocuments(type, maxBytes);
          const parsed = docs.parse(report.document.envelope);
          await onOpenDocument(parsed, report);
          ui.dialog.close();
        } catch (error) { setStatus(`Could not open captured document: ${error.message}`); }
      };
      actions.append(openDocBtn);
    }
    if (store?.clientId) {
      const pubBtn = element('button', 'Publish to HashBin (256t)', { type: 'button', id: 'feedback-viewer-publish' }, doc);
      let armed = false;
      pubBtn.onclick = () => {
        if (publishing) return;
        if (!armed) {
          pubBtn.disabled = true;
          setStatus('Preparing HashBin save…');
          store.init().then(() => {
            armed = true;
            pubBtn.textContent = 'Approve on HashBin';
            pubBtn.disabled = false;
            setStatus('Click "Approve on HashBin" to publish these verified bytes to 256t.');
          }, error => { setStatus(error.message); pubBtn.disabled = false; });
          return;
        }
        try {
          const snap = getSnapshot ? getSnapshot() : null;
          const pending = store.publish(payloadText, snap, { kind: 'report', cid: cidValue, fileName: reportFileName(report, cidValue), contentType: 'application/json' });
          publishing = true; pubBtn.disabled = true;
          setStatus('Waiting for approval on HashBin…');
          pending.then(result => {
            if (result.redirected) return;
            setStatus(`Published to 256t: ${report256tUrl(result.cid)}`);
            pubBtn.textContent = 'Published';
          }, error => { setStatus(error.message); pubBtn.disabled = false; })
            .finally(() => { publishing = false; });
        } catch (error) { setStatus(error.message); }
      };
      actions.append(pubBtn);
    }
    const copyMdBtn = element('button', 'Copy Markdown', { type: 'button' }, doc);
    copyMdBtn.onclick = () => copyReportMarkdown(report, { cid: cidValue, clipboard: nav?.clipboard })
      .then(() => setStatus('Markdown summary copied.'), error => setStatus(error.message));
    const dlBtn = element('button', 'Download JSON', { type: 'button' }, doc);
    dlBtn.onclick = () => download(new Blob([payloadText], { type: 'application/json' }), reportFileName(report, cidValue));
    actions.append(copyMdBtn, dlBtn);
    const repo = report.app?.repo || config.repo;
    if (repo) {
      try {
        const gh = element('a', 'Open GitHub Issue ↗', { href: githubIssueUrl(report, { cid: cidValue, repo }), target: '_blank', rel: 'noopener noreferrer' }, doc);
        actions.append(gh);
      } catch { /* ignore invalid repo */ }
    }
    header.append(actions);
    output.append(header);

    if (report.summary) {
      const box = element('div', null, { className: 'fk-entry' }, doc);
      box.append(element('strong', 'Summary', {}, doc), element('p', report.summary, {}, doc));
      output.append(box);
    }
    if (report.notes) {
      const box = element('div', null, { className: 'fk-entry' }, doc);
      box.append(element('strong', 'Notes', {}, doc), element('pre', report.notes, {}, doc));
      output.append(box);
    }
    if (report.details && Object.keys(report.details).length) {
      const box = element('div', null, { className: 'fk-entry' }, doc);
      box.append(element('strong', 'Details', {}, doc));
      for (const [k, v] of Object.entries(report.details)) {
        box.append(element('p', `${k}: ${v}`, { className: 'fk-entry-meta' }, doc));
      }
      output.append(box);
    }
    if (report.qa?.length) {
      const box = element('div', null, { className: 'fk-entry' }, doc);
      box.append(element('strong', 'Clarifying Q&A', {}, doc));
      for (const pair of report.qa) {
        box.append(element('p', `Q: ${pair.question}`, {}, doc), element('p', `A: ${pair.answer}`, { className: 'fk-entry-meta' }, doc));
      }
      output.append(box);
    }
    if (report.screenshots?.length) {
      const box = element('div', null, { className: 'fk-entry' }, doc);
      box.append(element('strong', `Screenshots (${report.screenshots.length})`, {}, doc));
      const grid = element('div', null, { className: 'fk-screenshot-list' }, doc);
      for (const shot of report.screenshots) {
        const card = element('figure', null, { className: 'fk-screenshot-card' }, doc);
        const img = element('img', null, { src: `data:${shot.mime};base64,${shot.data}`, alt: shot.caption || shot.name }, doc);
        const cap = element('figcaption', `${shot.name} (${formatBytes(shot.bytes)})${shot.caption ? ` — ${shot.caption}` : ''}`, { className: 'fk-entry-meta' }, doc);
        const dlShot = element('button', 'Download image', { type: 'button' }, doc);
        dlShot.onclick = () => download(new Blob([decodeBase64Bytes(shot.data)], { type: shot.mime }), shot.name);
        card.append(img, cap, dlShot);
        grid.append(card);
      }
      box.append(grid);
      output.append(box);
    }
    if (report.logs?.length) {
      const details = element('details', null, {}, doc);
      const logLines = report.logs.map(l => `${l.at} [${l.level.toUpperCase()}]${l.source ? ` [${l.source}]` : ''} ${l.message}`).join('\n');
      details.append(element('summary', `Console & error logs (${report.logs.length})`, {}, doc), element('pre', logLines, {}, doc));
      output.append(details);
    }
    const envDetails = element('details', null, {}, doc);
    envDetails.append(
      element('summary', 'Version & environment', {}, doc),
      element('pre', JSON.stringify({ app: report.app, environment: report.environment, ...(report.extra !== undefined ? { extra: report.extra } : {}) }, null, 2), {}, doc)
    );
    output.append(envDetails);
  }

  loadCidBtn.onclick = () => { void loadByCid(cidInput.value); };
  cidInput.onkeydown = event => { if (event.key === 'Enter') void loadByCid(cidInput.value); };
  pasteBtn.onclick = async () => {
    const text = pasteArea.value.trim();
    if (!text) { setStatus('Paste report JSON or a QR sequence frame first.'); return; }
    try {
      if (text.startsWith('FKQR1:')) await handleQrFrameText(text);
      else await displayPayload(text);
    } catch (error) { setStatus(error.message); }
  };
  jsonFile.onchange = async () => {
    const file = jsonFile.files?.[0];
    jsonFile.value = '';
    if (!file) return;
    try { await displayPayload(new Uint8Array(await file.arrayBuffer())); }
    catch (error) { setStatus(error.message); }
  };
  async function scanImageFiles(files) {
    const current = ++revision;
    for (const file of files) {
      if (current !== revision) return;
      try {
        const value = await qrScanner.fromImage(file);
        if (!value) { setStatus(`No QR code found in ${file.name || 'image'}.`); continue; }
        const done = await handleQrFrameText(value);
        if (done) return;
      } catch (error) { setStatus(error.message); }
    }
  }
  qrImages.onchange = () => {
    const list = [...(qrImages.files ?? [])];
    qrImages.value = '';
    if (list.length) void scanImageFiles(list);
  };
  resetQrBtn.onclick = () => {
    receiver.reset();
    qrProgress.textContent = '';
    resetQrBtn.hidden = true;
    setStatus('QR sequence scan reset.');
  };
  qrCamBtn.onclick = async () => {
    stopCamera();
    cameraController = new AbortController();
    const current = ++revision;
    video.hidden = false;
    stopCamBtn.hidden = false;
    setStatus('Point your camera at the QR code sequence…');
    try {
      await qrScanner.fromCamera(video, {
        continuous: true,
        signal: cameraController.signal,
        onResult: async value => {
          if (current !== revision) return true;
          return handleQrFrameText(value);
        },
        onError: error => { if (current === revision) setStatus(error.message); },
      });
    } catch (error) {
      if (current === revision) { stopCamera(); setStatus(`Camera could not start: ${error.message}`); }
    }
  };
  stopCamBtn.onclick = () => { stopCamera(); setStatus('Camera stopped.'); };

  ui.dialog.addEventListener('paste', event => {
    const img = [...(event.clipboardData?.items ?? [])].find(item => item.type.startsWith('image/'))?.getAsFile();
    if (img) { event.preventDefault(); void scanImageFiles([img]); }
  });
  ui.dialog.addEventListener('dragover', event => event.preventDefault());
  ui.dialog.addEventListener('drop', event => {
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    const imgs = files.filter(f => f.type.startsWith('image/'));
    if (imgs.length) void scanImageFiles(imgs);
    else if (files[0]) void files[0].arrayBuffer().then(buf => displayPayload(new Uint8Array(buf))).catch(err => setStatus(err.message));
  });

  return Object.freeze({
    ...ui,
    loadByCid,
    loadPayload: displayPayload,
    addQrFrame: handleQrFrameText,
    getReport: () => currentReport ? { report: currentReport, cid: currentCid, payload: currentPayload } : null,
    open(initialCid = '') {
      if (initialCid) { cidInput.value = initialCid; void loadByCid(initialCid); }
      ui.open();
    },
    destroy() { stopCamera(); revision++; receiver.reset(); ui.destroy(); },
  });
}
