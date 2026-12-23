import { createDialog } from '../ui/dialog.js';
import { acceptImages } from '../ui/images.js';
import { describeError } from '../ui/on-error.js';
import { isCID } from '../core/cid.js';
import { onRuntimeChange, registerFeedbackPanel, setFeedbackPanelFactory, unregisterFeedbackPanel } from '../core/runtime-context.js';
import { createAiSection } from './ai-section.js';
import { collectAsyncEnvironment, collectEnvironment } from './collector.js';
import { createDestinations } from './destinations.js';
import { createEvidence } from './evidence.js';
import { report256tUrl } from './export.js';
import { createReportForm } from './form.js';
import { createPanelContext } from './panel-context.js';
import { problemReports } from './problem-reports.js';
import { normalizeReport } from './schema.js';
import { createScreenshots } from './screenshots.js';
import { createReportViewer } from './viewer.js';

/** The form's button, and what it says beside "Report a problem". */
const FORM_LABEL = 'Report bug / Feature', DETAILED_LABEL = 'Detailed report / Feature';

/**
 * Standard Feedback / Bug Report & Feature Request panel for any Fragment Kit app.
 * Collects version info, environment, console/error/network logs, screenshots (with
 * built-in blackout/blur/highlight annotation), optional document snapshot, user notes,
 * and AI assistance (auto-wired to live createAi() when present, or zero-network
 * copy-prompt / paste-JSON handoff otherwise). Exports identical CID-verified bundles
 * to 256t/HashBin, copy/paste (Markdown, rich HTML, JSON), visible QR code sequences,
 * unpacked ZIP archive, local JSON file, GitHub Issues & Gist, Web Share, mailto:,
 * optional Subetha notifications, and optional HTTPS intake webhooks.
 */
export function createFeedbackPanel({
  config = null,
  type = null,
  urlState = null,
  store = null,
  collector = null,
  getSnapshot = null,
  getDocumentCid = null,
  captureScreenshot = null,
  getExtra = null,
  appVersion = null,
  kitVersion = null,
  offlineStatus = null,
  assistant = undefined,
  services = null,
  subethaTopic = null,
  supportEmail = null,
  webhookUrl = null,
  webhookHeaders = null,
  shell = null,
  container = null,
  onOpenDocument = null,
  scanner = null,
  autoOpenReport = true,
  isDefault = false,
  fetchSource = (...args) => globalThis.fetch(...args),
  document: doc = globalThis.document,
  window: win = globalThis.window,
  navigator: nav = globalThis.navigator,
} = {}) {
  const context = createPanelContext({
    config, type, urlState, store, collector, getSnapshot, getDocumentCid, captureScreenshot, offlineStatus, services, subethaTopic,
    supportEmail, webhookUrl, webhookHeaders, onOpenDocument, fetchSource, document: doc, window: win, navigator: nav,
  });
  const button = context.button(FORM_LABEL, 'feedback-open');
  const problems = problemReports(context, { appVersion });
  const problemButton = context.button('Report a problem', 'problem-report-open');
  problemButton.onclick = () => {
    problemButton.closest?.('dialog')?.close?.();
    void problems.open();
  };
  (container ?? shell?.drawer?.body ?? doc?.body)?.append(problemButton, button);

  const appParts = () => ({
    config: context.config(),
    type: context.type(),
    store: context.store(),
    getSnapshot: context.snapshotSource(),
    onOpenDocument: context.documentOpener(),
  });
  const viewer = createReportViewer({ ...appParts(), scanner, resolveContext: appParts, fetchSource, document: doc, navigator: nav });

  const status = context.element('p', '', { role: 'status', id: 'feedback-status' });
  const say = text => {
    status.textContent = text;
  };
  const ui = createDialog('Report bug or request feature', {
    id: 'feedback-dialog',
    document: doc,
    onClose() {
      ai.cancel();
      destinations.close();
    },
  });

  const form = createReportForm(context, { onChange: changed });
  const evidence = createEvidence(context, { onChange: changed, say });
  const screenshots = createScreenshots(context, { onChange: changed, say });
  /** The report as the reader sees it, for the AI section to change and to put back. */
  const editor = Object.freeze({
    changed,
    capture: () => ({ form: form.capture(), evidence: evidence.capture(), screenshots: screenshots.capture() }),
    restore(state) {
      form.restore(state.form);
      evidence.restore(state.evidence);
      screenshots.restore(state.screenshots);
      changed();
    },
    write(report) {
      form.write(report);
      evidence.restore({ includeDocument: Boolean(report.document?.included), keptLogs: structuredClone(report.logs) });
      screenshots.restore(report.screenshots);
      changed();
    },
  });
  const ai = createAiSection(context, { assistant, buildDraft, editor });
  const destinations = createDestinations(context, {
    buildDraft,
    screenshots: screenshots.read,
    openViewer() {
      ui.dialog.close();
      viewer.open();
    },
    status,
  });
  const evidenceSection = context.element('div', null, { className: 'fk-feedback-section' });
  evidenceSection.append(...evidence.elements, ...screenshots.elements);
  ui.body.append(form.section, evidenceSection, ai.section, destinations.section);
  acceptImages(ui.dialog, images => {
    void screenshots.addFiles(images);
  });

  let storageEstimate = null;
  function readExtra() {
    try {
      const extra = getExtra?.();
      return extra === undefined ? {} : { extra };
    } catch { return {}; }
  }
  function buildDraft() {
    const current = context.config();
    return normalizeReport({
      ...form.read(),
      ...collectEnvironment({
        config: current, appVersion, kitVersion, offlineStatus: context.offlineReady(), storageEstimate,
        href: win?.location?.href ?? '', document: doc, window: win, navigator: nav,
      }),
      ...evidence.read(),
      screenshots: screenshots.read(),
      qa: ai.answers(),
      ...readExtra(),
    }, { maxBytes: current.maxBytes, redact: true });
  }
  function refreshPreview() {
    try {
      evidence.show(buildDraft());
      void destinations.refreshQr();
    } catch (error) { evidence.showProblem(error.message); }
  }
  function changed() {
    destinations.disarm();
    destinations.showPublished(null);
    refreshPreview();
    ai.refreshDestination();
  }
  function syncCapabilities() {
    evidence.sync();
    destinations.sync();
    problemButton.hidden = !problems.enabled;
    button.textContent = problems.enabled ? DETAILED_LABEL : FORM_LABEL;
  }
  syncCapabilities();

  function open({ kind = 'bug' } = {}) {
    button.closest?.('dialog')?.close?.();
    form.setKind(kind);
    syncCapabilities();
    destinations.disarm();
    refreshPreview();
    void ai.refreshModels();
    void collectAsyncEnvironment({ navigator: nav }).then(({ storage }) => {
      if (!storage) return;
      storageEstimate = storage;
      if (ui.dialog.open) refreshPreview();
    });
    ui.open();
    form.focusTitle();
  }

  /**
   * Opens the app's own problem report when its owner takes them, and otherwise the form filled in with
   * the error (src/ui/on-error.js). Words the reader typed stay.
   */
  function reportError(error, { doing = '', at = new Date().toISOString() } = {}) {
    if (problems.enabled) {
      problems.failed(error, { doing });
      void problems.open();
      return;
    }
    const { title, text } = describeError(error, { doing });
    form.fillError(title, `${text}\nAt: ${at}`);
    evidence.preferErrors();
    open();
    form.focusNotes();
    const issues = destinations.hasIssues() ? '; Open GitHub Issue files it with the developers' : '';
    say(`The error is filled in. Add what you were doing if it helps, then choose how to send it${issues}. Nothing is sent until you do.`);
  }
  button.onclick = () => open();

  let lastPublishedCid = null;
  /** Handle a detached HashBin redirect result ({kind:'report', cid, error}). */
  async function published(result) {
    if (result?.kind !== 'report') return;
    if (result.error) {
      say(result.error);
      return;
    }
    if (!result.cid || result.cid === lastPublishedCid) return;
    lastPublishedCid = result.cid;
    destinations.showPublished(result.cid);
    say(`Report saved to 256t: ${report256tUrl(result.cid, { contentBase: context.contentBase() })}`);
    ui.open();
  }

  const unsubscribeRuntime = onRuntimeChange((_ctx, change) => {
    syncCapabilities();
    if (change === 'ai') void ai.refreshModels();
  }, doc);

  const api = Object.freeze({
    button,
    dialog: ui.dialog,
    viewer,
    open,
    reportError,
    /** Keeps an error the reader was shown for a later problem report. Nothing opens. */
    noteError: problems.failed,
    openViewer: cid => viewer.open(cid),
    published,
    buildDraft,
    setAssistant: ai.setAssistant,
    refreshModels: ai.refreshModels,
    destroy() {
      unsubscribeRuntime();
      unregisterFeedbackPanel(api, doc);
      destinations.destroy();
      ai.cancel();
      viewer.destroy();
      ui.destroy();
      button.remove();
      problemButton.remove();
    },
  });
  registerFeedbackPanel(api, { explicit: !isDefault }, doc);
  if (autoOpenReport) openLinkedReport(api, win?.location?.search);
  return api;
}

/** Opens the verified report viewer when the page was opened with `?report=<cid>`. */
function openLinkedReport({ dialog, viewer }, search) {
  const linked = new URLSearchParams(search ?? '').get('report');
  if (linked === null) return;
  const cid = linked.trim();
  queueMicrotask(() => {
    if (!dialog.isConnected) return;
    if (isCID(cid)) {
      viewer.open(cid);
      return;
    }
    viewer.open();
    void viewer.loadByCid(cid);
  });
}

// The app shell opens this panel from its menu unless the app makes its own.
setFeedbackPanelFactory(createFeedbackPanel);
