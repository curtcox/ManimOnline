import { createDialog, element } from '../ui/dialog.js';
import { bounded, formatBytes, MAX_BYTES } from '../core/bytes.js';
import { cid as parseCid, computeCID, isCID } from '../core/cid.js';
import { loadContent } from '../core/content.js';
import { parseReportBundle } from './schema.js';
import { createReportView } from './report-view.js';
import { acceptImages } from '../ui/images.js';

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
  resolveContext = null,
  fetchSource = (...args) => globalThis.fetch(...args),
  maxBytes = config.maxBytes ?? MAX_BYTES,
  document: doc = globalThis.document,
  navigator: nav = globalThis.navigator,
} = {}) {
  const ctx = () => resolveContext ? resolveContext() : { config, type, store, getSnapshot, onOpenDocument };
  const contentBase = () => (ctx()?.config ?? config)?.hashbin?.contentBase;
  let qr = null;
  /** The QR reader, fetched when a code is first scanned: most readers never scan one, and it is large. */
  async function loadQr() {
    const [{ QrScanner }, { createQrSequenceReceiver }] = await Promise.all([import('../qr/scan.js'), import('../qr/sequence.js')]);
    qr ??= { scanner: scanner ?? new QrScanner({ document: doc, navigator: nav }), receiver: createQrSequenceReceiver({ maxBytes }) };
    return qr;
  }
  let cameraController = null, revision = 0, currentReport = null, currentPayload = null, currentCid = null;

  const stopCamera = () => {
    cameraController?.abort();
    cameraController = null;
    video.hidden = true;
    stopCamBtn.hidden = true;
  };

  const ui = createDialog('Inspect / receive report', {
    id: 'feedback-viewer-dialog',
    document: doc,
    onClose: () => {
      stopCamera();
      revision++;
    },
  });

  const intro = element('p',
    'Load a report from a 256t link/CID, pasted JSON, local file, or visible QR code sequence. Reports are verified before display and never '
    + 'execute code.', { className: 'fk-entry-meta' }, doc);

  // Source controls
  const sourceBox = element('div', null, { className: 'fk-feedback-section' }, doc);
  const cidRow = element('div', null, { className: 'fk-feedback-row' }, doc);
  const cidInput = element('input', null,
    {
      type: 'text', id: 'feedback-viewer-cid', placeholder: `256t CID or ${contentBase() ?? 'https://256t.us/'}… link`,
      'aria-label': 'Report 256t CID or link',
    }, doc);
  const loadCidBtn = element('button', 'Load CID', { type: 'button', id: 'feedback-viewer-load-cid' }, doc);
  cidRow.append(cidInput, loadCidBtn);

  const fileRow = element('div', null, { className: 'fk-feedback-row' }, doc);
  const jsonFile = element('input', null,
    { type: 'file', accept: '.json,application/json', id: 'feedback-viewer-file', 'aria-label': 'Open report JSON file' }, doc);
  const jsonFileLabel = element('label', 'Open report file', {}, doc);
  jsonFileLabel.append(jsonFile);
  const qrCamBtn = element('button', 'Scan QR sequence', { type: 'button', id: 'feedback-viewer-qr-scan' }, doc);
  const stopCamBtn = element('button', 'Stop camera', { type: 'button' }, doc);
  stopCamBtn.hidden = true;
  const qrImages = element('input', null,
    { type: 'file', accept: 'image/*', multiple: true, id: 'feedback-viewer-qr-images', 'aria-label': 'Open QR sequence images' }, doc);
  const qrImagesLabel = element('label', 'Open QR image(s)', {}, doc);
  qrImagesLabel.append(qrImages);
  const resetQrBtn = element('button', 'Reset QR scan', { type: 'button' }, doc);
  resetQrBtn.hidden = true;
  fileRow.append(jsonFileLabel, qrCamBtn, stopCamBtn, qrImagesLabel, resetQrBtn);

  const pasteDetails = element('details', null, {}, doc);
  const pasteArea = element('textarea', null,
    {
      id: 'feedback-viewer-paste', rows: '4', placeholder: 'Paste report JSON or a QR sequence frame (FKQR1:…)',
      'aria-label': 'Paste report JSON or QR frame',
    }, doc);
  const pasteBtn = element('button', 'Load pasted text', { type: 'button', id: 'feedback-viewer-load-paste' }, doc);
  pasteDetails.append(element('summary', 'Paste report JSON or QR frame', {}, doc), pasteArea, pasteBtn);

  const video = element('video', null, { 'aria-label': 'QR sequence camera preview' }, doc);
  video.hidden = true;
  const status = element('p', '', { role: 'status', id: 'feedback-viewer-status' }, doc);
  const qrProgress = element('p', '', { className: 'fk-entry-meta', id: 'feedback-viewer-qr-progress' }, doc);
  sourceBox.append(cidRow, fileRow, pasteDetails, video, qrProgress, status);

  // Rendered report output
  const output = element('div', null, { className: 'fk-feedback-viewer-output', id: 'feedback-viewer-output' }, doc);
  ui.body.append(intro, sourceBox, output);

  function setStatus(msg) {
    status.textContent = msg;
  }
  /** What the app has now; anything its live context leaves out is as given at creation. */
  function current() {
    const given = { config, type, store, getSnapshot, onOpenDocument };
    return { ...given, ...Object.fromEntries(Object.entries(ctx()).filter(([key, value]) => key in given && value !== null && value !== undefined)) };
  }
  const renderReport = createReportView({
    output, context: current, contentBase, maxBytes, setStatus, close: () => ui.dialog.close(), document: doc, navigator: nav,
  });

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
    const { receiver } = await loadQr(), step = receiver.add(trimmed);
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
    if (!value) {
      setStatus(`Enter a valid 256t CID or ${contentBase() ?? 'https://256t.us/'}… link.`);
      return;
    }
    const current = ++revision;
    setStatus('Loading and verifying report from 256t…');
    try {
      const content = await loadContent(value, { maxBytes, fetchSource, selfHosted: config.selfHosted, contentBase: contentBase() });
      if (current !== revision) return;
      await displayPayload(content, { expectedCid: value });
    } catch (error) {
      if (current === revision) setStatus(error.message);
    }
  }

  loadCidBtn.onclick = () => {
    void loadByCid(cidInput.value);
  };
  cidInput.onkeydown = event => {
    if (event.key === 'Enter') void loadByCid(cidInput.value);
  };
  pasteBtn.onclick = async () => {
    const text = pasteArea.value.trim();
    if (!text) {
      setStatus('Paste report JSON or a QR sequence frame first.');
      return;
    }
    try {
      if (text.startsWith('FKQR1:')) await handleQrFrameText(text);
      else await displayPayload(text);
    } catch (error) { setStatus(error.message); }
  };
  jsonFile.onchange = async () => {
    const file = jsonFile.files?.[0];
    jsonFile.value = '';
    if (!file) return;
    try {
      await displayPayload(new Uint8Array(await file.arrayBuffer()));
    } catch (error) { setStatus(error.message); }
  };
  async function scanImageFiles(files) {
    const current = ++revision;
    for (const file of files) {
      if (current !== revision) return;
      try {
        const value = await (await loadQr()).scanner.fromImage(file);
        if (!value) {
          setStatus(`No QR code found in ${file.name || 'image'}.`);
          continue;
        }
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
    qr?.receiver.reset();
    qrProgress.textContent = '';
    resetQrBtn.hidden = true;
    setStatus('QR sequence scan reset.');
  };
  qrCamBtn.onclick = async () => {
    stopCamera();
    cameraController = new AbortController();
    const { signal } = cameraController;
    const current = ++revision;
    video.hidden = false;
    stopCamBtn.hidden = false;
    setStatus('Point your camera at the QR code sequence…');
    try {
      const reader = await loadQr();
      if (signal.aborted) return;
      await reader.scanner.fromCamera(video, {
        continuous: true,
        signal,
        onResult: async value => {
          if (current !== revision) return true;
          return handleQrFrameText(value);
        },
        onError: error => { if (current === revision) setStatus(error.message); },
      });
    } catch (error) {
      if (current === revision) {
        stopCamera();
        setStatus(`Camera could not start: ${error.message}`);
      }
    }
  };
  stopCamBtn.onclick = () => {
    stopCamera();
    setStatus('Camera stopped.');
  };

  acceptImages(ui.dialog, images => {
    void scanImageFiles(images);
  }, file => {
    file.arrayBuffer().then(buffer => displayPayload(new Uint8Array(buffer))).catch(error => setStatus(error.message));
  });

  return Object.freeze({
    ...ui,
    loadByCid,
    loadPayload: displayPayload,
    addQrFrame: handleQrFrameText,
    getReport: () => currentReport ? { report: currentReport, cid: currentCid, payload: currentPayload } : null,
    open(initialCid = '') {
      if (initialCid) {
        cidInput.value = initialCid;
        void loadByCid(initialCid);
      }
      ui.open();
    },
    destroy() {
      stopCamera();
      revision++;
      qr?.receiver.reset();
      ui.destroy();
    },
  });
}
