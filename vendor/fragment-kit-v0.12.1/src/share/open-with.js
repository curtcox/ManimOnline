// "Open with…": offer the apps in the configured registry that can take this document (spec/256t-app.md T4,
// CLIENT-REUSE.md §1). Before anything happens it says which app will open the document, what the link sends
// and what stays behind. Opening is open-with by URL, from a click, in a new tab, with `run=0`: nothing runs
// until the person acts in the receiving app. Nothing is fetched; the registry is configuration.
import { createDialog, element } from '../ui/dialog.js';
import { createAppRegistry } from '../core/apps.js';
import { bytes, formatBytes } from '../core/bytes.js';

const baseURL = href => {
  const url = new URL(href);
  return url.origin + url.pathname.replace(/[^/]*$/, '');
};

/**
 * The apps that can open `doc`, with the link each would get and what the person should know. Data only.
 * `exclude` lists base URLs to leave out (this app's own addresses).
 */
export function openWithChoices({ registry, urlState, type, doc, exclude = [] }) {
  const payload = urlState.documents.serialize(doc), size = bytes(payload).length;
  const skip = new Set(exclude.map(baseURL));
  return registry.find({ type: type.type, version: 1, bytes: size })
    .filter(app => app.opens.includes('v1') && !skip.has(app.origin + app.path))
    .map(app => {
      const href = urlState.build(doc, { url: app.origin + app.path, run: false, legacy: false }).href;
      const lost = ['Local drafts, saved documents and history stay in this app.'];
      if (type.settingsKeys?.length) lost.unshift(`This app's own settings (${type.settingsKeys.join(', ')}) are not sent.`);
      return Object.freeze({
        app, href, host: new URL(app.origin).host + app.path,
        sends: `The whole document (${formatBytes(size)}) in the link's fragment. The fragment is not sent to the app's server, but the app's page reads it.`,
        lost: Object.freeze(lost),
        runs: 'It opens without running. Nothing runs until you choose to there.',
      });
    });
}

/**
 * The Open with… dialog. `registry` defaults to the app's configured one (`config.apps.registry`). `open(href)`
 * defaults to a new tab with no opener or referrer.
 */
export function createOpenWithDialog({ config, urlState, type, getSnapshot, registry = createAppRegistry({ config }),
  exclude = [config.canonicalOrigin, config.recoveryOrigin, globalThis.location?.href].filter(Boolean),
  open = href => globalThis.open?.(href, '_blank', 'noopener,noreferrer'), document = globalThis.document }) {
  const ui = createDialog('Open with…', { id: 'open-with-dialog', document });
  const list = element('ul', null, { className: 'fk-open-with', id: 'open-with-list' }, document);
  const status = element('p', '', { role: 'status', id: 'open-with-status' }, document);
  ui.body.append(element('p',
    `Apps from ${registry.name
      ? `the ${registry.name} list`
      : 'this app\'s list'} that open ${type.type} documents. Each opens in a new tab with a copy of this document; this one stays as it is.`, {},
        document), list, status);
  function render() {
    status.textContent = '';
    let choices;
    try {
      choices = openWithChoices({ registry, urlState, type, doc: structuredClone(getSnapshot()), exclude });
    } catch (error) {
      list.replaceChildren();
      status.textContent = error.message;
      return;
    }
    if (!choices.length) {
      list.replaceChildren();
      status.textContent = `No other app in the list opens ${type.type} documents of this size.`;
      return;
    }
    list.replaceChildren(...choices.map(choice => {
      const item = element('li', null, {}, document);
      const heading = element('p', null, {}, document);
      heading.append(element('strong', choice.app.name, {}, document), ` — ${choice.host}`);
      const details = element('ul', null, {}, document);
      details.append(element('li', `Sends: ${choice.sends}`, {}, document),
        ...choice.lost.map(text => element('li', `Stays here: ${text}`, {}, document)), element('li', choice.runs, {}, document));
      const go = element('button', `Open in ${choice.app.name}`, { type: 'button', 'aria-label': `Open in ${choice.app.name} at ${choice.host}` }, document);
      go.onclick = () => {
        open(choice.href);
        status.textContent = `Opened ${choice.app.name} in a new tab.`;
      };
      item.append(heading, ...(choice.app.description ? [element('p', choice.app.description, {}, document)] : []), details, go);
      return item;
    }));
  }
  return { ...ui, render, open() {
    render();
    ui.open();
  } };
}
