import { element, createDialog } from '../ui/dialog.js';
import { showFailure } from '../ui/on-error.js';
import { bytes } from '../core/bytes.js';
import { getRuntimeContext, registerHashBinPanel } from '../core/runtime-context.js';

export class HashBinPanel {
  constructor({
      store, urlState, getSnapshot, getFingerprint = () => JSON.stringify(getSnapshot()), onLoad, onSaved = () => {},
      onDetached = () => {}, container = document.body,
  }) {
    Object.assign(this, { store, urlState, getSnapshot, getFingerprint, onLoad, onSaved, onDetached });
    this.revision = 0;
    this.input = element('input', null, { 'aria-label': 'HashBin CID, saved link or @name', placeholder: 'CID, saved link or @name', id: 'hashbin-cid' });
    this.loadButton = element('button', 'Load from HashBin', { type: 'button', id: 'hashbin-load' });
    this.saveButton = element('button', 'Save to HashBin', { type: 'button', id: 'hashbin-save' });
    this.status = element('span', '', { role: 'status', id: 'hashbin-status' });
    container.append(this.input, this.loadButton, this.saveButton, this.status);
    this.ui = createDialog('Save to HashBin', { id: 'hashbin-dialog', onClose: () => {
      this.dialogRevision++;
    } });
    this.dialog = this.ui.dialog;
    this.message = element('p', '', { role: 'status', id: 'hashbin-message' });
    this.confirm = element('button', 'Review on HashBin', { type: 'button', id: 'hashbin-confirm' });
    this.ui.body.append(this.message, this.confirm);
    this.loadButton.onclick = () => this.load(this.input.value);
    this.input.onkeydown = event => {
      if (event.key === 'Enter') this.load(this.input.value);
    };
    this.saveButton.onclick = () => this.openSave();
    this.confirm.onclick = () => this.commit();
    this.dialogRevision = 0;
    registerHashBinPanel(this, container?.ownerDocument);
  }
  cancelLoad() {
    this.revision++;
    if (this.status.textContent === 'Loading from HashBin…') this.status.textContent = '';
  }
  async load(input) {
    const revision = ++this.revision;
    this.status.textContent = 'Loading from HashBin…';
    try {
      // A name resolves to a CID first; the document is then loaded, verified and linked by that CID.
      const cid = this.store.cid(input) ?? (this.store.alias?.(input) ? await this.store.resolve(input) : null);
      if (revision !== this.revision) return;
      if (!cid) throw Object.assign(new Error('Enter a valid HashBin CID, saved link or @name.'), { expected: true });
      const snapshot = await this.store.load(cid);
      if (revision !== this.revision) return;
      await this.onLoad(snapshot, cid);
      if (revision === this.revision) this.status.textContent = 'Loaded from HashBin.';
    } catch (error) { if (revision === this.revision) showFailure(this.status, error, { doing: 'Loading from HashBin' }); }
  }
  async openSave() {
    if (this.saving) return;
    const revision = ++this.dialogRevision;
    this.confirm.disabled = true;
    this.confirm.textContent = 'Review on HashBin';
    this.message.textContent = 'Preparing save…';
    this.ui.open();
    try {
      this.snapshot = structuredClone(this.getSnapshot());
      this.payload = this.store.documents.serialize(this.snapshot);
      this.fingerprint = this.getFingerprint();
      await this.store.init();
      if (revision !== this.dialogRevision) return;
      this.message.textContent =
        `${bytes(this.payload).length} bytes. Anyone with the saved link or its CID can read this document; it is served from `
        + `${this.store.hosts.content}. HashBin shows the retention, exact price and your balance, and you approve the save on `
        + `${this.store.hosts.service}. This editor never holds your HashBin sign-in.`;
      this.confirm.disabled = false;
    } catch (error) { if (revision === this.dialogRevision) showFailure(this.message, error, { doing: 'Saving to HashBin' }); }
  }
  async commit() {
    if (this.confirm.disabled || this.saving) return;
    if (this.fingerprint !== this.getFingerprint()) {
      await this.openSave();
      return;
    }
    this.confirm.disabled = true;
    this.saving = true;
    try {
      const pending = this.store.publish(this.payload, this.snapshot);
      this.message.textContent = 'Waiting for your approval on HashBin…';
      const result = await pending;
      if (result.redirected) return;
      const href = this.urlState.link(location.href, result.cid);
      if (this.fingerprint === this.getFingerprint()) await this.onSaved(result.cid, this.fingerprint, href);
      this.status.textContent = 'Saved to HashBin.';
      this.message.replaceChildren(element('a', 'Open saved source', { href }));
      this.confirm.textContent = 'Saved';
    } catch (error) {
      showFailure(this.message, error, { doing: 'Saving to HashBin' });
      this.confirm.disabled = false;
    } finally { this.saving = false; }
  }
  failed({ error, expected }) { showFailure(this.status, Object.assign(new Error(error), { expected }), { doing: 'Saving to HashBin' }); }
  async published(hash) {
    const revision = ++this.revision;
    const result = await this.store.published(hash);
    if (!result || revision !== this.revision) return;
    const detached = Boolean(result.kind);
    if (result.snapshot) await this.onLoad(result.snapshot, result.error || detached ? null : result.cid);
    if (revision !== this.revision) return;
    if (detached) {
      // The published CID belongs to a library export, stored revision, or feedback report, not the editor document.
      history.replaceState(null, '', result.snapshot ? this.urlState.build(result.snapshot).href : this.urlState.scrub(location.href).href);
      const detachedMessage = result.kind === 'library'
        ? 'Library exported to HashBin.' : result.kind === 'report' ? 'Report saved to HashBin.' : 'Revision saved to HashBin.';
      if (result.error) this.failed(result);
      else this.status.textContent = detachedMessage;
      if (!result.error) {
        await this.onDetached(result);
        const ctx = getRuntimeContext(this.dialog?.ownerDocument);
        if (result.kind === 'report' && ctx.defaultFeedback) await ctx.defaultFeedback.published?.(result);
      }
    } else if (result.error) this.failed(result);
    else if (result.cid) await this.onSaved(result.cid, this.getFingerprint(), this.urlState.link(location.href, result.cid));
    return result;
  }
}
