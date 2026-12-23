import { bounded } from '../core/bytes.js';
import { isCID } from '../core/cid.js';
import { loadContent } from '../core/content.js';
import { createDialog } from '../ui/dialog.js';
import { formatDate, plural } from '../ui/words.js';
import { LibraryError } from './backends.js';

const DECISIONS = Object.freeze({
  import: 'Import',
  skip: 'Skip',
  'merge-local': 'Merge, keeping the local head',
  'merge-imported': 'Merge, using the imported head',
  copy: 'Import as a copy',
});
/** What each status is called, and the decisions it offers, the default first. A conflict has no default. */
const STATUSES = Object.freeze({
  new: { label: 'New', decisions: ['import', 'skip'] },
  same: { label: 'Identical', decisions: ['skip', 'merge-local', 'merge-imported', 'copy'] },
  conflict: { label: 'Conflicts with a local document', decisions: ['merge-local', 'merge-imported', 'copy', 'skip'] },
});

/** Previews an export from a file or HashBin, and imports what the reader decides for each document. */
export class ImportDialog {
  constructor(panel) {
    this.panel = panel;
    this.pending = null;
    this.revision = 0;
    const { element, button } = panel.elements;
    this.ui = createDialog('Import library', { id: 'library-import-dialog', document: panel.document });
    this.source = element('input', null, {
      type: 'text', id: 'library-import-cid', placeholder: 'CID or 256t link', 'aria-label': 'Export CID or link',
    });
    this.file = element('input', null, {
      type: 'file', id: 'library-import-file', accept: '.json,application/json', 'aria-label': 'Export file',
    });
    const previewButton = button('Preview', 'library-import-preview');
    this.message = element('p', '', { role: 'status', id: 'library-import-status' });
    this.area = element('div', null, { className: 'fk-import-preview' });
    this.confirm = button('Import', 'library-import-commit');
    previewButton.onclick = () => this.preview();
    this.confirm.onclick = () => this.commit();
    this.ui.body.append(
      element('p', 'Import an export made on another device, browser or deployment. Contents are verified before anything is written.'),
      this.source, this.file, previewButton, this.message, this.area, this.confirm);
  }
  open() {
    this.message.textContent = '';
    this.clear();
    this.ui.open();
  }
  clear() {
    this.pending = null;
    this.area.replaceChildren();
    this.confirm.hidden = true;
  }
  async read() {
    const { store, maxBytes, fetchSource } = this.panel, file = this.file.files?.[0], value = this.source.value.trim();
    if (file) return bounded(new Uint8Array(await file.arrayBuffer()), maxBytes);
    if (!value) throw new LibraryError('invalid', 'Enter an export CID or choose a file.');
    const cid = store?.cid(value) ?? (isCID(value) ? value : null);
    if (!cid) throw new LibraryError('invalid', 'Enter a valid export CID or 256t link, or choose a file.');
    const { selfHosted, hashbin } = store?.config ?? {};
    return loadContent(cid, { maxBytes, fetchSource, selfHosted, contentBase: hashbin?.contentBase });
  }
  async preview() {
    const revision = ++this.revision;
    this.message.textContent = 'Reading the export…';
    this.clear();
    try {
      const preview = await this.panel.library.previewImport(await this.read());
      if (revision !== this.revision) return;
      this.pending = preview;
      this.show(preview.entries);
      const app = preview.app ?? 'this app';
      this.message.textContent = `Export from ${app} made ${formatDate(preview.exportedAt)} (${preview.mode}). Review it, then import.`;
    } catch (error) {
      if (revision === this.revision) this.panel.showProblem(this.message, error);
    }
  }
  show(entries) {
    this.area.replaceChildren(...entries.map(item => this.row(item)));
    if (!entries.length) this.area.append(this.panel.elements.element('p', 'The export lists no documents.'));
    this.confirm.hidden = !entries.length;
  }
  row(item) {
    const { element } = this.panel.elements, { label, decisions } = STATUSES[item.status], name = item.name || 'Untitled';
    const meta = [plural(item.revisions, 'revision')];
    if (item.added) meta.push(`${item.added} new`);
    if (item.remote) meta.push(`${item.remote} kept on 256t`);
    const select = element('select', null, { 'aria-label': `What to do with ${name}`, 'data-index': item.index });
    if (item.status === 'conflict') select.append(element('option', 'Choose…', { value: '', disabled: true, selected: true }));
    select.append(...decisions.map(value => element('option', DECISIONS[value], { value })));
    const row = element('div', null, { className: 'fk-entry' });
    row.append(element('p', `${name} — ${label}`, { className: 'fk-entry-title' }),
      element('p', meta.join(' · '), { className: 'fk-entry-meta' }), select);
    return row;
  }
  async commit() {
    if (this.confirm.disabled || !this.pending) return;
    const { panel } = this;
    const decisions = Object.fromEntries([...this.area.querySelectorAll('select[data-index]')].map(({ dataset, value }) => [dataset.index, value]));
    this.confirm.disabled = true;
    try {
      const { entries, revisions, remote } = await panel.library.commitImport(this.pending, decisions);
      const kept = remote ? `, ${remote} kept on 256t` : '';
      this.message.textContent = `Imported ${plural(entries, 'document')} (${plural(revisions, 'revision')}${kept}).`;
      this.pending = null;
      this.area.replaceChildren();
      panel.refreshList();
      if (remote) {
        const fetchAll = panel.elements.button('Fetch all from 256t now', 'library-import-fetch');
        fetchAll.onclick = () => panel.fetchAll(fetchAll);
        this.area.append(fetchAll);
      }
    } catch (error) {
      panel.showProblem(this.message, error);
      if (error.code === 'changed' || error.code === 'invalid') this.pending = null;
    }
    this.confirm.disabled = false;
  }
}
