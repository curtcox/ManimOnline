import { createElements } from '../ui/dialog.js';
import { ensureRuntimeCollector, getRuntimeContext, registerCollector } from '../core/runtime-context.js';

/**
 * What a feedback panel reads from its options, or else from the app's other parts. Every answer is looked
 * up when it is asked for, since the app may add its store, services or assistant after the panel.
 */
export function createPanelContext(options) {
  const { document: doc, window: win, navigator: nav, collector } = options;
  const runtime = () => getRuntimeContext(doc);
  const config = () => options.config ?? runtime().config ?? {};
  const hashbinPanel = () => runtime().hashbinPanel;
  if (collector) registerCollector(collector, doc);
  else ensureRuntimeCollector(doc, config());

  return Object.freeze({
    document: doc,
    window: win,
    navigator: nav,
    options,
    ...createElements(doc),
    config,
    contentBase: () => config().hashbin?.contentBase,
    /** Where the app is, or where it lives when this page has no address. */
    baseUrl: () => win?.location?.href || config().canonicalOrigin || '',
    type: () => options.type ?? runtime().type ?? null,
    urlState: () => options.urlState ?? runtime().urlState ?? hashbinPanel()?.urlState ?? null,
    store: () => options.store ?? runtime().store ?? hashbinPanel()?.store ?? null,
    /** The function that returns the open document, or null when the app has none. */
    snapshotSource: () => options.getSnapshot ?? hashbinPanel()?.getSnapshot ?? null,
    documentOpener: () => options.onOpenDocument ?? (hashbinPanel()?.onLoad ? opened => hashbinPanel().onLoad(opened, null) : null),
    services: () => options.services ?? runtime().services ?? null,
    collector: () => collector ?? runtime().collector ?? ensureRuntimeCollector(doc, config()),
    assistant: () => runtime().aiAssistant ?? null,
    offlineReady() {
      const { offlineStatus } = options;
      if (typeof offlineStatus === 'function') return offlineStatus();
      return typeof offlineStatus === 'boolean' ? offlineStatus : runtime().offlineReady;
    },
    subethaTopic: () => options.subethaTopic ?? config().feedback?.subethaTopic ?? 'feedback',
    supportEmail: () => options.supportEmail ?? config().feedback?.supportEmail ?? '',
    webhookUrl: () => options.webhookUrl ?? config().feedback?.webhookUrl ?? '',
    webhookHeaders: () => options.webhookHeaders ?? config().feedback?.webhookHeaders ?? {},
  });
}
