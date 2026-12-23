import { decodeBase64Bytes } from './schema.js';
import { report256tUrl, reportViewerUrl, reportFileName, buildReportZip, githubIssueUrl, copyReportMarkdown } from './export.js';
import { formatBytes } from '../core/bytes.js';
import { createDocuments } from '../core/envelope.js';
import { createElements, download } from '../ui/dialog.js';

/** A verified report's contents, as text and images. */
function reportSections(report, { element, button }) {
  const sections = [];
  function section(title, ...nodes) {
    const box = element('div', null, { className: 'fk-entry' });
    box.append(element('strong', title), ...nodes);
    sections.push(box);
  }
  function folded(title, text) {
    const details = element('details');
    details.append(element('summary', title), element('pre', text));
    sections.push(details);
  }
  const meta = text => element('p', text, { className: 'fk-entry-meta' });
  function screenshot(shot) {
    const card = element('figure', null, { className: 'fk-screenshot-card' }), save = button('Download image');
    save.onclick = () => download(new Blob([decodeBase64Bytes(shot.data)], { type: shot.mime }), shot.name);
    card.append(element('img', null, { src: `data:${shot.mime};base64,${shot.data}`, alt: shot.caption || shot.name }),
      element('figcaption', `${shot.name} (${formatBytes(shot.bytes)})${shot.caption ? ` — ${shot.caption}` : ''}`, { className: 'fk-entry-meta' }), save);
    return card;
  }
  const { summary, notes, details, qa, screenshots, logs, app, environment, extra } = report;
  if (summary) section('Summary', element('p', summary));
  if (notes) section('Notes', element('pre', notes));
  if (details && Object.keys(details).length) section('Details', ...Object.entries(details).map(([key, value]) => meta(`${key}: ${value}`)));
  if (qa?.length) section('Clarifying Q&A', ...qa.flatMap(({ question, answer }) => [element('p', `Q: ${question}`), meta(`A: ${answer}`)]));
  if (screenshots?.length) {
    const grid = element('div', null, { className: 'fk-screenshot-list' });
    grid.append(...screenshots.map(screenshot));
    section(`Screenshots (${screenshots.length})`, grid);
  }
  if (logs?.length) {
    folded(`Console & error logs (${logs.length})`,
      logs.map(({ at, level, source, message }) => `${at} [${level.toUpperCase()}]${source ? ` [${source}]` : ''} ${message}`).join('\n'));
  }
  folded('Version & environment', JSON.stringify({ app, environment, ...(extra !== undefined ? { extra } : {}) }, null, 2));
  return sections;
}

/**
 * Shows verified reports in `output`, with what can be done with one. `context()` gives the app's current config,
 * document type, store and callbacks; `payload` is always the exact text that was verified.
 */
export function createReportView({ output, context, contentBase, maxBytes, setStatus, close, document, navigator }) {
  const parts = createElements(document), { element, button } = parts;
  let publishing = false;
  const failed = error => setStatus(error.message);

  function openButton(report, { type, onOpenDocument }) {
    const open = button('Open captured document in app', 'feedback-viewer-open-doc');
    open.onclick = async () => {
      try {
        const doc = createDocuments(type, maxBytes).parse(report.document.envelope);
        await onOpenDocument(doc, report);
        close();
      } catch (error) { setStatus(`Could not open captured document: ${error.message}`); }
    };
    return open;
  }
  function publishButton(report, cid, payload, { store, getSnapshot }) {
    const publish = button('Publish to HashBin (256t)', 'feedback-viewer-publish');
    let armed = false;
    const refused = error => {
      failed(error);
      publish.disabled = false;
    };
    function prepare() {
      publish.disabled = true;
      setStatus('Preparing HashBin save…');
      store.init().then(() => {
        armed = true;
        publish.textContent = 'Approve on HashBin';
        publish.disabled = false;
        setStatus('Click "Approve on HashBin" to publish these verified bytes to 256t.');
      }, refused);
    }
    // Publishing starts synchronously in this click, so the browser allows HashBin's window.
    function approve() {
      const pending = store.publish(payload, getSnapshot ? getSnapshot() : null,
        { kind: 'report', cid, fileName: reportFileName(report, cid), contentType: 'application/json' });
      publishing = true;
      publish.disabled = true;
      setStatus('Waiting for approval on HashBin…');
      pending.then(result => {
        if (result.redirected) return;
        setStatus(`Published to 256t: ${report256tUrl(result.cid, { contentBase: contentBase() })}`);
        publish.textContent = 'Published';
      }, refused).finally(() => { publishing = false; });
    }
    publish.onclick = () => {
      if (publishing) return;
      if (!armed) {
        prepare();
        return;
      }
      try {
        approve();
      } catch (error) { failed(error); }
    };
    return publish;
  }
  function exportButtons(report, cid, payload) {
    const markdown = button('Copy Markdown'), json = button('Download JSON'), zip = button('Download ZIP', 'feedback-viewer-download-zip');
    markdown.onclick = () => copyReportMarkdown(report, { cid, contentBase: contentBase(), clipboard: navigator?.clipboard })
      .then(() => setStatus('Markdown summary copied.'), failed);
    json.onclick = () => download(new Blob([payload], { type: 'application/json' }), reportFileName(report, cid));
    zip.onclick = () => {
      try {
        const { bytes, fileName } = buildReportZip(report, { cid, contentBase: contentBase(), payload, maxBytes });
        download(new Blob([bytes], { type: 'application/zip' }), fileName);
        setStatus(`Downloaded ${fileName}.`);
      } catch (error) { failed(error); }
    };
    return [markdown, json, zip];
  }
  function links(report, cid, config) {
    const nodes = [], baseUrl = document?.defaultView?.location?.href || config?.canonicalOrigin || '', repo = report.app?.repo || config?.repo;
    if (baseUrl) {
      try {
        const href = reportViewerUrl(cid, { baseUrl }), copy = button('Copy viewer link');
        copy.onclick = () => navigator?.clipboard?.writeText(href).then(() => setStatus('Viewer link copied.'), failed);
        nodes.push(copy);
      } catch { /* The page address is not http(s): there is no viewer link. */ }
    }
    if (repo) {
      try {
        const href = githubIssueUrl(report, { cid, contentBase: contentBase(), repo });
        nodes.push(element('a', 'Open GitHub Issue ↗', { href, target: '_blank', rel: 'noopener noreferrer' }));
      } catch { /* The repository name is not usable. */ }
    }
    return nodes;
  }
  function header(report, cid, payload) {
    const box = element('div', null, { className: 'fk-entry' }), title = element('div', null, { className: 'fk-entry-title' });
    title.append(element('span', report.kind === 'feature' ? 'Feature request' : 'Bug report', { className: 'fk-badge' }),
      element('strong', report.title || 'Untitled report'));
    const { name, slug, appVersion, kitVersion } = report.app ?? {};
    const about = [name || slug, appVersion && `app ${appVersion}`, kitVersion && `kit ${kitVersion}`, report.createdAt].filter(Boolean);
    const source = element('p', '', { className: 'fk-entry-meta' }), href = report256tUrl(cid, { contentBase: contentBase() });
    source.append('256t CID: ', element('a', cid, { href, target: '_blank', rel: 'noopener noreferrer' }));
    const live = context(), actions = element('div', null, { className: 'fk-entry-actions' });
    if (live.onOpenDocument && live.type && report.document?.included && report.document.envelope) actions.append(openButton(report, live));
    if (live.store?.clientId) actions.append(publishButton(report, cid, payload, live));
    actions.append(...exportButtons(report, cid, payload), ...links(report, cid, live.config));
    box.append(title, element('p', about.join(' · '), { className: 'fk-entry-meta' }), source, actions);
    return box;
  }
  return (report, cid, payload) => output.replaceChildren(header(report, cid, payload), ...reportSections(report, parts));
}
