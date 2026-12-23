import { MAX_BYTES } from '../core/bytes.js';
import { computeCID } from '../core/cid.js';
import { createDialog, createElements } from '../ui/dialog.js';
import { showFailure } from '../ui/on-error.js';
import { LibraryError } from './backends.js';
import { BrowserDialog } from './browser-dialog.js';
import { ExportDialog } from './export-dialog.js';
import { ImportDialog } from './import-dialog.js';
import { SaveAsDialog } from './save-as-dialog.js';

const PUBLISHED = Object.freeze({ library: 'Library exported to HashBin.', revision: 'Revision saved to HashBin.' });

/** The library's buttons and status, and which saved document the editor holds. Each dialog has its own module. */
export class LibraryPanel {
  constructor({ library, store = null, urlState, getSnapshot, getFingerprint = () => JSON.stringify(getSnapshot()), onLoad,
    shell = null, container = null, drafts = null, maxBytes = MAX_BYTES, fetchSource = (...args) => globalThis.fetch(...args),
    onStatus = null, document = globalThis.document }) {
    Object.assign(this, { library, store, urlState, getSnapshot, getFingerprint, onLoad, shell, drafts, maxBytes, fetchSource, onStatus, document });
    this.elements = createElements(document);
    this.bound = null;     // {id, head, name} of the entry this editor is bound to
    this.basedOn = null;   // revision the editor content was loaded/saved from
    this.saved = null;     // getFingerprint() at the last save or load
    this.revision = 0;     // guard for loads and async status
    this.publishing = false;
    this.dialogs = {};     // made when first opened
    if (document?.createElement) this.mount(container ?? shell?.drawer?.body ?? shell?.toolbar ?? document.body);
    this.unsubscribe = library.subscribe?.(() => {
      this.refreshStatus();
      this.refreshList();
    }) ?? null;
  }
  mount(container) {
    const control = (text, id, run) => {
      const button = this.elements.button(text, id);
      button.onclick = () => {
        button.closest?.('dialog')?.close?.();
        run();
      };
      return button;
    };
    this.saveButton = control('Save', 'library-save', () => {
      void this.save();
    });
    this.saveAsButton = control('Save as…', 'library-save-as', () => this.openSaveAs());
    this.openButton = control('Library', 'library-open', () => this.openLibraryDialog());
    this.statusEl = this.elements.element('span', '', { role: 'status', id: 'library-status', className: 'fk-library-status' });
    container.append(this.saveButton, this.saveAsButton, this.openButton, this.statusEl);
    this.refreshStatus();
  }

  /* Dialogs */
  openSaveAs(options) { (this.dialogs.saveAs ??= new SaveAsDialog(this)).open(options); }
  openLibraryDialog() { (this.dialogs.browser ??= new BrowserDialog(this)).open(); }
  openExport(entries) { (this.dialogs.export ??= new ExportDialog(this)).open(entries); }
  openImport() { (this.dialogs.import ??= new ImportDialog(this)).open(); }
  refreshList() { this.dialogs.browser?.refresh(); }
  /** Confirm/choice helper: resolves the chosen value, or null when dismissed. */
  choose({ title, message, choices }) {
    const { element, button } = this.elements, ui = createDialog(title, { document: this.document });
    ui.body.append(element('p', message));
    return new Promise(resolve => {
      let settled = false;
      const settle = value => {
        if (settled) return;
        settled = true;
        ui.destroy();
        resolve(value);
      };
      ui.body.append(...choices.map(({ label, value }) => {
        const choice = button(label);
        choice.onclick = () => settle(value);
        return choice;
      }));
      ui.dialog.addEventListener('close', () => settle(null));
      ui.open();
    });
  }

  /* Status */
  status(message) {
    if (this.statusEl) this.statusEl.textContent = message;
    this.onStatus?.(message);
  }
  showProblem(target, error) { showFailure(target, error, { doing: 'Using the library' }); }
  failed(error) {
    this.status(error.message);
    if (this.statusEl) this.showProblem(this.statusEl, error);
  }
  /** Recompute the bound-entry status. Safe to call on every edit. */
  refreshStatus() {
    if (!this.statusEl) return;
    const { bound } = this, unsaved = bound && this.getFingerprint() !== this.saved;
    this.statusEl.textContent = bound ? `${unsaved ? 'Unsaved changes to' : 'Library:'} “${bound.name}”` : '';
  }
  /** Explicit editor changes invalidate the saved fingerprint. */
  changed() { this.refreshStatus(); }

  /* Which saved document the editor holds */
  /** The editor now holds this entry's `basedOn` revision, unedited. */
  bind(entry, basedOn = entry.head) {
    this.follow(entry, basedOn);
    this.saved = this.getFingerprint();
  }
  /** The editor's document came from this entry, whether or not it has been edited since. */
  follow({ id, head, name }, basedOn) {
    this.bound = { id, head, name };
    this.basedOn = basedOn;
  }
  unbind() {
    this.bound = null;
    this.basedOn = null;
    this.refreshStatus();
  }
  /** The consumer calls this after an explicit URL/CID load ({kind,source}) or another applied document
      ({record:false}, for drafts, examples and restores). Recording never blocks the load. */
  async opened(doc, { kind = 'link', source, record = true } = {}) {
    const revision = ++this.revision;
    this.saved = this.getFingerprint();
    try {
      const matches = record ? (await this.library.record(doc, { kind, cid: source })).matches : await this.library.match(doc);
      if (revision !== this.revision) return;
      const [found] = matches ?? [];
      if (!found) {
        this.unbind();
        return;
      }
      this.follow(found.entry, found.revision.id);
      this.status(`Library: “${found.entry.name}” (matched)`);
    } catch { this.unbind(); }
  }
  /** Load a revision explicitly through the consumer's onLoad guard, then bind to its entry. */
  async load(revisionId) {
    const current = ++this.revision;
    this.status('Loading from the library…');
    try {
      const { doc, revision, entry } = await this.library.load(revisionId);
      if (current !== this.revision) return;
      await this.onLoad(doc, { entry, revision });
      if (current !== this.revision) return;
      this.bind(entry, revision.id);
      this.refreshStatus();
      this.status(`Opened “${entry.name}”.`);
    } catch (error) {
      if (current === this.revision) this.failed(error);
    }
  }
  /** Puts a recently opened document in the editor, bound to the entry that has the same contents, if any. */
  async showRecent(doc, recent) {
    const current = ++this.revision;
    await this.onLoad(doc, { recent });
    if (current !== this.revision) return;
    const [found] = recent.cid ? await this.library.match(recent.cid) : [];
    if (found) this.follow(found.entry, found.revision.id);
    else this.unbind();
    this.saved = this.getFingerprint();
    this.refreshStatus();
  }
  cancelLoad() {
    this.revision++;
    this.refreshStatus();
  }

  /* Saving */
  async save() {
    if (this.publishing) return;
    if (!this.bound) {
      this.openSaveAs();
      return;
    }
    const doc = this.getSnapshot();
    try {
      const result = await this.library.save({ doc, entry: this.bound.id, expectedHead: this.bound.head, parent: this.basedOn ?? this.bound.head });
      if (result.unchanged) this.status('Already saved in the library.');
      else this.savedTo(result);
    } catch (error) {
      if (error instanceof LibraryError && error.code === 'conflict') await this.settleConflict(doc, error);
      else this.failed(error);
    }
  }
  savedTo({ entry, revision }) {
    this.bind({ ...entry, head: revision.id });
    this.refreshStatus();
    this.status(`Saved to “${entry.name}”.`);
  }
  async settleConflict(doc, { message, entry }) {
    const action = await this.choose({
      title: 'Saved elsewhere',
      message: `${message} Saving anyway keeps both revisions in the history.`,
      choices: [{ label: 'Save anyway', value: 'save' }, { label: 'Save as a new document', value: 'as' }, { label: 'Cancel', value: null }],
    });
    if (action === 'as') this.openSaveAs();
    if (action !== 'save') return;
    try {
      // The other tab's head stays in history as a sibling branch.
      this.savedTo(await this.library.save({ doc, entry: entry.id, parent: this.basedOn ?? undefined }));
    } catch (error) { this.failed(error); }
  }

  /* 256t and HashBin */
  /** Handle a detached HashBin result ({kind:'library'|'revision'}); wire to HashBinPanel's onDetached. */
  async published(result) {
    if (!result) return;
    if (result.error) {
      this.status(result.error);
      return;
    }
    try {
      if (result.kind === 'revision' && result.cid) await this.library.markPublished(result.cid);
      this.status(PUBLISHED[result.kind === 'library' ? 'library' : 'revision']);
      this.refreshList();
    } catch (error) { this.failed(error); }
  }
  /** Arm a button so the following click publishes synchronously (popup-safe). */
  armPublish(button, { payload, ...file }) {
    const label = button.textContent;
    button.textContent = 'Approve on HashBin';
    button.disabled = false;
    button.onclick = () => {
      if (this.publishing) return;
      let pending;
      try {
        pending = this.store.publish(payload, this.getSnapshot(), file);
      } catch (error) {
        this.failed(error);
        return;
      }
      this.publishing = true;
      button.disabled = true;
      this.status('Waiting for your approval on HashBin…');
      const finish = () => {
        button.disabled = false;
        button.textContent = label;
      };
      pending.finally(() => {
        this.publishing = false;
      }).then(async result => {
        if (result.redirected) return; // the redirect callback finishes through published()
        await this.published({ kind: file.kind, cid: result.cid });
        finish();
      }, error => {
        this.failed(error);
        finish();
      });
    };
  }
  /** Publishes one revision in two clicks: the first loads its bytes and the SDK, the next opens HashBin. */
  revisionPublishButton(revisionId) {
    const button = this.elements.button('Publish to 256t');
    button.onclick = async () => {
      button.disabled = true;
      try {
        const { text, revision } = await this.library.load(revisionId);
        if (await computeCID(text) !== revision.cid) throw new LibraryError('damaged', 'This stored revision is damaged and cannot be published.');
        await this.store.init();
        this.armPublish(button, { kind: 'revision', payload: text, cid: revision.cid });
      } catch (error) {
        this.failed(error);
        button.disabled = false;
      }
    };
    return button;
  }
  async fetchAll(button) {
    button.disabled = true;
    try {
      const { fetched, total, failed } = await this.library.fetchMissing({ onProgress: progress => {
        this.status(`Fetched ${progress.done} of ${progress.total} from 256t…`);
      } });
      this.status(failed.length ? `Fetched ${fetched} of ${total}; ${failed.length} could not be fetched.` : `Fetched ${fetched} from 256t.`);
      this.refreshList();
    } catch (error) { this.failed(error); }
    button.disabled = false;
  }
  destroy() {
    this.unsubscribe?.();
    this.revision++;
    const { browser, ...others } = this.dialogs;
    browser?.destroy();
    for (const { ui } of Object.values(others)) ui.destroy();
    for (const node of [this.saveButton, this.saveAsButton, this.openButton, this.statusEl]) node?.remove?.();
  }
}

export function createLibraryPanel(options) {
  return new LibraryPanel(options);
}
