import { formatBytes } from '../core/bytes.js';
import { computeCID } from '../core/cid.js';
import { createDialog, download } from '../ui/dialog.js';
import { formatDate, plural } from '../ui/words.js';
import { LibraryError } from './backends.js';

const MODES = Object.freeze({
  'self-contained': 'Self-contained: every document’s contents inside the file',
  compact: 'Compact: contents already on 256t are referenced, new work is included',
  references: 'References only: every revision must already be published to 256t',
});
const DEFAULT_MODE = 'self-contained';

/** Exports chosen documents to a file, or publishes them to HashBin in two clicks. */
export class ExportDialog {
  constructor(panel) {
    this.panel = panel;
    this.armed = false;
    this.revision = 0; // Changes with the selection, so an export of an older one is never armed.
    const { element, button, labelled } = panel.elements, hosts = panel.store?.hosts;
    this.ui = createDialog('Export library', { id: 'library-export-dialog', document: panel.document });
    this.scope = element('div', null, { className: 'fk-export-scope', id: 'library-export-scope' });
    this.modes = element('div', null, { className: 'fk-export-modes', role: 'radiogroup', 'aria-label': 'Export form' });
    for (const [value, label] of Object.entries(MODES)) {
      const radio = element('input', null, { type: 'radio', name: 'library-export-mode', value, id: `library-export-mode-${value}` });
      radio.checked = value === DEFAULT_MODE;
      radio.onchange = () => this.disarm();
      this.modes.append(labelled(radio, label));
    }
    this.message = element('p', '', { role: 'status', id: 'library-export-status' });
    this.missing = element('div', null, { className: 'fk-missing' });
    this.downloadButton = button('Download file', 'library-export-download');
    this.publishButton = button('Publish to HashBin', 'library-export-publish');
    this.downloadButton.onclick = () => this.download();
    this.publishButton.hidden = !panel.store?.clientId;
    this.ui.body.append(
      element('p', 'An export contains the document contents you select plus the names, descriptions and timestamps kept here. '
        + `Anyone with the file or CID can read them. Publishing sends the export to ${hosts?.service ?? 'hashbin.org'} `
        + `and stores it on ${hosts?.content ?? '256t.us'}.`),
      this.scope, this.modes, this.message, this.missing, this.downloadButton, this.publishButton);
  }
  open(entries) {
    const { element, labelled } = this.panel.elements;
    this.scope.replaceChildren(...entries.map(entry => {
      const box = element('input', null, { type: 'checkbox', value: entry.id, id: `library-export-entry-${entry.id}` });
      box.checked = true;
      box.onchange = () => this.disarm();
      return labelled(box, entry.name);
    }));
    this.message.textContent = '';
    this.missing.replaceChildren();
    this.disarm();
    this.ui.open();
  }
  selection() {
    const entries = [...this.scope.querySelectorAll('input[type="checkbox"]')].filter(box => box.checked).map(box => box.value);
    return { entries, mode: this.modes.querySelector('input[type="radio"]:checked')?.value ?? DEFAULT_MODE };
  }
  /** The next click on Publish prepares an export again, since what to export has changed. */
  disarm() {
    this.armed = false;
    this.revision++;
    this.publishButton.textContent = 'Publish to HashBin';
    this.publishButton.disabled = false;
    this.publishButton.onclick = () => this.preparePublish();
  }
  async download(omitUnpublished = false) {
    try {
      const result = await this.panel.library.exportCatalog({ ...this.selection(), omitUnpublished });
      download(new Blob([result.payload], { type: 'application/json' }), result.fileName);
      this.message.textContent = `Downloaded ${plural(result.entries, 'document')} (${formatBytes(result.bytes)}).`;
    } catch (error) { this.showProblem(error); }
  }
  async preparePublish(omitUnpublished = false) {
    if (this.armed) return;
    const { library, store } = this.panel, current = ++this.revision;
    this.publishButton.disabled = true;
    this.message.textContent = 'Preparing the export…';
    try {
      const [result] = await Promise.all([library.exportCatalog({ ...this.selection(), omitUnpublished }), store.init()]);
      const { payload, fileName, contentType } = result, cid = await computeCID(payload);
      if (current !== this.revision) {
        this.message.textContent = 'The selection changed while the export was being prepared. Publish it again.';
        return;
      }
      this.missing.replaceChildren();
      this.message.textContent = `${plural(result.entries, 'document')}, ${formatBytes(result.bytes)}. Anyone with its CID can read it. `
        + `HashBin shows the retention and exact price; you approve on ${store.hosts?.service ?? 'hashbin.org'}.`;
      this.armed = true;
      this.panel.armPublish(this.publishButton, { kind: 'library', payload, cid, fileName, contentType });
    } catch (error) {
      if (current !== this.revision) return;
      this.publishButton.disabled = false;
      this.message.textContent = '';
      this.showProblem(error);
    }
  }
  /** Says what is wrong, and lists the documents behind it when there is something to do about each. */
  showProblem(error) {
    this.panel.showProblem(this.message, error);
    if (!(error instanceof LibraryError)) return;
    if (error.code === 'unpublished' && error.missing) this.showUnpublished(error.missing);
    if (error.code === 'too-large' && error.breakdown) {
      const { element } = this.panel.elements;
      this.missing.replaceChildren(...error.breakdown.map(row =>
        element('p', `${row.name} — ${formatBytes(row.bytes)}`, { className: 'fk-entry-meta' })));
    }
  }
  showUnpublished(missing) {
    const { element, button } = this.panel.elements;
    const rows = missing.map(item => {
      const row = element('div', null, { className: 'fk-entry' });
      row.append(element('p', `${item.name} — revision from ${formatDate(item.savedAt)}`, { className: 'fk-entry-meta' }));
      if (this.panel.store?.clientId) row.append(this.panel.revisionPublishButton(item.revision));
      return row;
    });
    const omit = button('Export without them', 'library-export-omit');
    const omitPublish = button('Publish export without them', 'library-export-omit-publish');
    omit.onclick = () => this.download(true);
    omitPublish.onclick = () => this.preparePublish(true);
    this.missing.replaceChildren(element('p', 'Publish each revision first (one approval each), or export without them:'), ...rows, omit, omitPublish);
  }
}
