const contexts = new WeakMap();
const FALLBACK_KEY = {};
let collectorFactory = null;
let feedbackPanelFactory = null;

function keyFor(doc) {
  return doc && typeof doc === 'object' ? doc : FALLBACK_KEY;
}

export function getRuntimeContext(doc = globalThis.document) {
  const key = keyFor(doc);
  let ctx = contexts.get(key);
  if (!ctx) {
    ctx = {
      config: null,
      type: null,
      urlState: null,
      store: null,
      hashbinPanel: null,
      offlineReady: null,
      ai: null,
      aiAssistant: null,
      services: null,
      collector: null,
      autoCollector: false,
      defaultFeedback: null,
      explicitFeedback: null,
      problemReports: null,
      steps: [],
      listeners: new Set(),
    };
    contexts.set(key, ctx);
    if (doc?.addEventListener) {
      doc.addEventListener('fk:offline-status', event => {
        ctx.offlineReady = Boolean(event?.detail?.ready);
        notify(ctx, 'offline');
      });
    }
  }
  return ctx;
}

function notify(ctx, change) {
  for (const fn of [...ctx.listeners]) {
    try {
      fn(ctx, change);
    } catch { /* never break callers */ }
  }
}

export function onRuntimeChange(fn, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.listeners.add(fn);
  return () => {
    ctx.listeners.delete(fn);
  };
}

export function setCollectorFactory(factory) {
  collectorFactory = factory;
}

/** The feedback module supplies the panel the shell mounts, so the shell does not depend on it. */
export function setFeedbackPanelFactory(factory) {
  feedbackPanelFactory = factory;
}

export function createDefaultFeedbackPanel(options) {
  return feedbackPanelFactory?.(options) ?? null;
}

export function ensureRuntimeCollector(doc = globalThis.document, config = null) {
  const ctx = getRuntimeContext(doc);
  const cfg = config ?? ctx.config;
  if (cfg?.feedback?.enabled === false) return null;
  if (ctx.collector) return ctx.collector;
  if (!collectorFactory) return null;
  // Only auto-start in real browser documents so isolated Node unit tests stay untouched.
  const win = doc?.nodeType === 9 ? doc.defaultView : null;
  if (!win?.console) return null;
  const fb = cfg?.feedback ?? {};
  ctx.collector = collectorFactory({
    captureConsole: fb.captureConsole !== false,
    captureErrors: fb.captureErrors !== false,
    captureNetwork: fb.captureNetwork !== false,
    global: win,
  });
  ctx.autoCollector = true;
  notify(ctx, 'collector');
  return ctx.collector;
}

export function registerConfig(config, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.config = config;
  if (config?.feedback?.enabled === false && ctx.autoCollector && ctx.collector) {
    ctx.collector.destroy?.();
    ctx.collector = null;
    ctx.autoCollector = false;
  } else if (config?.feedback?.enabled !== false) {
    ensureRuntimeCollector(doc, config);
  }
  notify(ctx, 'config');
}

export function registerUrlState(urlState, { config = null, type = null } = {}, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.urlState = urlState;
  if (config && !ctx.config) ctx.config = config;
  if (type) ctx.type = type;
  notify(ctx, 'urlState');
}

export function registerStore(store, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.store = store;
  if (store?.config && !ctx.config) ctx.config = store.config;
  if (store?.type && !ctx.type) ctx.type = store.type;
  notify(ctx, 'store');
}

export function registerHashBinPanel(panel, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.hashbinPanel = panel;
  if (panel?.store && !ctx.store) ctx.store = panel.store;
  if (panel?.urlState && !ctx.urlState) ctx.urlState = panel.urlState;
  notify(ctx, 'hashbinPanel');
}

export function registerOfflineStatus(ready, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.offlineReady = Boolean(ready);
  notify(ctx, 'offline');
}

export function registerAiAssistant(ai, assistant, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.ai = ai;
  ctx.aiAssistant = assistant;
  notify(ctx, 'ai');
}

export function registerServices(services, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.services = services;
  notify(ctx, 'services');
}

export function registerCollector(collector, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  if (ctx.autoCollector && ctx.collector && ctx.collector !== collector) {
    ctx.collector.destroy?.();
    ctx.autoCollector = false;
  }
  ctx.collector = collector;
  notify(ctx, 'collector');
}

const MAX_EARLY_STEPS = 100;
/**
 * Notes something the app or the reader did, for a problem report: a fixed name and small facts
 * (`{ format: 'csv', rows: 12 }`), never the document or what was typed. Kept in memory only.
 */
export function recordStep(what, detail = {}, { document: doc = globalThis.document } = {}) {
  const ctx = getRuntimeContext(doc);
  if (ctx.problemReports) {
    ctx.problemReports.step(what, detail);
    return;
  }
  ctx.steps.push({ at: Date.now(), what, detail });
  if (ctx.steps.length > MAX_EARLY_STEPS) ctx.steps.shift();
}

/** Problem reports take over the steps recorded before they were ready. */
export function registerProblemReports(problemReports, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  ctx.problemReports = problemReports;
  for (const { at, what, detail } of ctx.steps.splice(0)) problemReports.step(what, detail, at);
}

export function registerFeedbackPanel(panel, { explicit = true } = {}, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  if (explicit) {
    if (ctx.defaultFeedback && ctx.defaultFeedback !== panel) {
      const old = ctx.defaultFeedback;
      ctx.defaultFeedback = null;
      old.destroy?.();
    }
    ctx.explicitFeedback = panel;
  } else {
    ctx.defaultFeedback = panel;
  }
  notify(ctx, 'feedback');
}

export function unregisterFeedbackPanel(panel, doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  if (ctx.explicitFeedback === panel) ctx.explicitFeedback = null;
  if (ctx.defaultFeedback === panel) ctx.defaultFeedback = null;
}

export function activeFeedbackPanel(doc = globalThis.document) {
  const ctx = getRuntimeContext(doc);
  return ctx.explicitFeedback ?? ctx.defaultFeedback ?? null;
}
