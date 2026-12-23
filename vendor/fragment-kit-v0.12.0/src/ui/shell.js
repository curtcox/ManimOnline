import { element, createDialog } from './dialog.js';
import { createStorage } from '../core/storage.js';
import { createDefaultFeedbackPanel, getRuntimeContext } from '../core/runtime-context.js';
import { watchUncaught } from './on-error.js';

const compactLayouts = new WeakMap();
const CHROME_MODES = Object.freeze(['minimal', 'pill', 'expanded']);

function mountDefaultFeedback({ config, feedback, menu, doc }) {
  if (feedback === false) return null;
  const ctx = getRuntimeContext(doc);
  const cfg = config ?? ctx.config;
  if (cfg?.feedback?.enabled === false) return null;
  if (ctx.explicitFeedback || ctx.defaultFeedback) return ctx.explicitFeedback ?? ctx.defaultFeedback;
  if (!menu) return null;
  const overrides = feedback && typeof feedback === 'object' ? feedback : {};
  return createDefaultFeedbackPanel({
    config: cfg,
    container: menu,
    ...overrides,
    isDefault: true,
    document: doc,
    window: doc.defaultView ?? globalThis.window,
    navigator: doc.defaultView?.navigator ?? globalThis.navigator,
  });
}

function chromeStorage(config, doc) {
  const prefix = config?.storagePrefix, window = doc?.defaultView;
  if (!prefix || !window) return null;
  try {
    return createStorage({ prefix, window });
  } catch { return null; }
}

// Consumers can keep their own action/status nodes while sharing the compact minimal layout.
export function compactShell({ header, toolbar, status, config = null, feedback, chrome = 'minimal' } = {}) {
  compactLayouts.get(header)?.();
  const mode = CHROME_MODES.includes(chrome) ? chrome : 'minimal';
  header.classList.add('fk-compact');
  header.classList.toggle('fk-expanded', mode === 'expanded');
  const more = header.querySelector('.fk-more');
  const doc = header.ownerDocument;
  const ctx = getRuntimeContext(doc);
  const cfg = config ?? ctx.config;
  const menuDialog = doc.getElementById(more?.getAttribute('aria-controls'));
  const menu = menuDialog?.querySelector('.fk-dialog-body');
  if (toolbar) {
    toolbar.classList.add('fk-toolbar');
    header.insertBefore(toolbar, more);
    if (mode !== 'expanded' && !toolbar.children.length) toolbar.hidden = true;
  }

  // Collapse/expand chrome control so Fragment Kit consumes minimal (or zero flow) space when idle.
  const store = chromeStorage(cfg, doc);
  let storedPref = null;
  try {
    storedPref = store?.getItem('fk-chrome');
  } catch { storedPref = null; }
  let collapsed = storedPref === 'pill' ? true : storedPref === 'minimal' ? false : mode === 'pill';

  const collapseBtn = element('button', '▴', {
    type: 'button',
    className: 'fk-collapse',
    id: 'fk-chrome-collapse',
    'aria-label': 'Minimize toolbar',
    title: 'Minimize toolbar to corner button',
  }, doc);
  if (more) header.insertBefore(collapseBtn, more);
  else header.append(collapseBtn);

  let drawerToggle = null;
  if (menu) {
    drawerToggle = element('button', '', { type: 'button', id: 'fk-chrome-toggle', className: 'fk-chrome-toggle' }, doc);
    menu.prepend(drawerToggle);
  }

  function applyCollapsed(next, persist = false) {
    collapsed = Boolean(next);
    header.classList.toggle('fk-collapsed', collapsed);
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    if (more) more.setAttribute('data-fk-collapsed', String(collapsed));
    if (drawerToggle) drawerToggle.textContent = collapsed ? 'Show top bar' : 'Minimize bar';
    if (persist && store) {
      try {
        store.setItem('fk-chrome', collapsed ? 'pill' : 'minimal');
      } catch { /* ignore quota/private mode */ }
    }
  }
  collapseBtn.onclick = () => {
    applyCollapsed(true, true);
    more?.focus?.();
  };
  if (drawerToggle) {
    drawerToggle.onclick = () => {
      applyCollapsed(!collapsed, true);
      menuDialog?.close?.();
    };
  }
  applyCollapsed(collapsed, false);

  let destroyStatus = () => {};
  if (status) {
    status.classList.add('fk-status');
    const media = doc.defaultView.matchMedia('(max-width: 767px)');
    const summary = element('span', '', { className: 'fk-status-summary', role: 'status', 'aria-live': 'polite' }, doc);
    header.insertBefore(summary, collapseBtn);
    const update = () => {
      // The status itself sits in More, so its report button needs a twin up here.
      const primary = status.querySelector('[data-fk-primary-status], #status');
      const report = primary?.querySelector('.fk-report-error');
      const message = [...primary?.childNodes ?? []].filter(node => node !== report).map(node => node.textContent).join('').trim();
      const inMenu = Boolean(menu && (mode !== 'expanded' || media.matches));
      summary.textContent = message;
      if (report) {
        const twin = element('button', report.textContent, { type: 'button', className: 'fk-report-error' }, doc);
        twin.onclick = () => report.click();
        summary.append(' ', twin);
      }
      summary.title = message;
      summary.hidden = !inMenu || !message;
      status.classList.toggle('fk-menu-status', inMenu);
      if (inMenu) menu.append(status);
      else header.insertBefore(status, collapseBtn);
    };
    const observer = new doc.defaultView.MutationObserver(update);
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    media.addEventListener('change', update);
    update();
    destroyStatus = () => {
      media.removeEventListener('change', update);
      observer.disconnect();
      summary.remove();
    };
  }

  const ownedFeedback = (feedback !== false && !ctx.explicitFeedback && !ctx.defaultFeedback)
    ? mountDefaultFeedback({ config: cfg, feedback, menu, doc })
    : null;
  const stopWatching = feedback === false || cfg?.feedback?.enabled === false ? () => {} : watchUncaught(doc);
  const destroy = () => {
    stopWatching();
    destroyStatus();
    collapseBtn.remove();
    drawerToggle?.remove();
    header.classList.remove('fk-collapsed', 'fk-expanded');
    if (ownedFeedback && getRuntimeContext(doc).defaultFeedback === ownedFeedback) ownedFeedback.destroy();
  };
  compactLayouts.set(header, destroy);
  return {
    header,
    toolbar,
    status,
    feedback: ownedFeedback ?? getRuntimeContext(doc).explicitFeedback ?? getRuntimeContext(doc).defaultFeedback ?? null,
    isCollapsed: () => collapsed,
    setChrome: next => applyCollapsed(next === 'pill', false),
    destroy,
  };
}

export function createShell({ config, container = document.body, actions = [], feedback, chrome = 'minimal' } = {}) {
  const mode = CHROME_MODES.includes(chrome) ? chrome : 'minimal';
  const header = element('header', null, { className: 'fk-header' });
  const brand = element('a', config.name, { className: 'fk-brand', href: config.canonicalOrigin });
  const navigation = element('nav', null, { 'aria-label': 'Resources', className: 'fk-nav' });
  const more = element('button', 'More', { type: 'button', className: 'fk-more', 'aria-haspopup': 'dialog', 'aria-controls': 'fk-more-drawer' });
  const drawer = createDialog('More', { id: 'fk-more-drawer' });
  more.onclick = () => {
    more.focus();
    drawer.open();
  };
  const links = [['Docs ↗', config.docs], ['Gallery ↗', config.gallery], ['GitHub ↗', `https://github.com/${config.repo}`]];
  for (const [title, href] of links) {
    navigation.append(element('a', title, { href, target: '_blank', rel: 'noopener noreferrer' }));
    drawer.body.append(element('a', title, { href, target: '_blank', rel: 'noopener noreferrer' }));
  }
  const toolbar = element('div', null, { className: 'fk-toolbar', role: 'toolbar', 'aria-label': 'Document actions' });
  for (const { label, onClick, extra = false, primary = false, id } of actions) {
    if (mode !== 'expanded' && !primary) {
      // Minimal idle chrome keeps secondary actions cleanly inside More with their original IDs.
      const button = element('button', label, { type: 'button', ...(id ? { id } : {}) });
      button.onclick = () => {
        drawer.dialog.close();
        onClick();
      };
      drawer.body.append(button);
      continue;
    }
    const button = element('button', label, { type: 'button', ...(id ? { id } : {}), className: extra ? 'fk-mobile-extra' : '' });
    button.onclick = onClick;
    toolbar.append(button);
    if (extra) {
      const proxy = element('button', label, { type: 'button' });
      proxy.onclick = () => {
        drawer.dialog.close();
        button.click();
      };
      drawer.body.append(proxy);
    }
  }
  const notice = element('div', null, { className: 'fk-notice-slot', id: 'domain-migration-slot' });
  const status = element('footer', null, { className: 'fk-status', role: 'status' });
  const offlineStatus = element('span', 'Offline setup pending', { id: 'offline-status' });
  const draftStatus = element('span', '', { id: 'draft-status' });
  status.append(offlineStatus, draftStatus);
  header.append(brand, navigation, more);
  const compact = compactShell({ header, toolbar, status, config, feedback, chrome: mode });
  container.prepend(header, notice);
  return {
    header,
    toolbar,
    drawer,
    notice,
    status,
    offlineStatus,
    draftStatus,
    feedback: compact.feedback,
    isCollapsed: compact.isCollapsed,
    setChrome: compact.setChrome,
    destroy() {
      compactLayouts.get(header)?.();
      compactLayouts.delete(header);
      drawer.destroy();
      for (const node of [header, toolbar, notice, status]) node.remove();
    },
  };
}
