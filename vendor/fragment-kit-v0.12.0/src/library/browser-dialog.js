import { formatBytes } from '../core/bytes.js';
import { createDialog } from '../ui/dialog.js';
import { formatDate, plural } from '../ui/words.js';
import { DetailsDialog } from './details-dialog.js';

const DELETE_CHOICES = [{ label: 'Delete', value: true }, { label: 'Keep', value: false }];
function excerpt(value, limit) {
  const line = String(value ?? '').split('\n').find(Boolean)?.trim() ?? '';
  return [...line].slice(0, limit).join('');
}

/** Lists saved documents, one document's history, drafts and what was opened recently. */
export class BrowserDialog {
  constructor(panel) {
    this.panel = panel;
    this.library = panel.library;
    this.shown = null;  // The entry whose history is open, or null for the list.
    this.rendered = 0;  // Guards against an older list arriving after a newer one.
    this.ui = createDialog('Library', { id: 'library-dialog', document: panel.document });
    this.view = panel.elements.element('div', null, { className: 'fk-library-list', id: 'library-list' });
    this.ui.body.append(this.view);
  }
  open() {
    this.ui.open();
    void this.render(null);
  }
  close() { this.ui.dialog.close(); }
  refresh() {
    if (this.ui.dialog.open) void this.render(this.shown);
  }
  destroy() {
    this.details?.ui.destroy();
    this.ui.destroy();
  }
  /** Shows an entry's history, or the list of documents for null. */
  async render(entry) {
    const rendered = ++this.rendered;
    this.shown = entry;
    try {
      const nodes = entry ? this.history(entry, await this.library.history(entry.id))
        : this.list(...await Promise.all([this.library.entries(), this.library.recent(), this.library.usage()]));
      if (rendered === this.rendered && this.ui.dialog.open) this.view.replaceChildren(...nodes);
    } catch (error) { this.panel.failed(error); }
  }

  /* Pieces every view uses */
  text(tag, value, className) { return this.panel.elements.element(tag, value, className ? { className } : {}); }
  /** A button whose failures are shown in the panel's status. */
  action(label, run, id) {
    const button = this.panel.elements.button(label, id);
    button.onclick = async () => {
      try {
        await run(button);
      } catch (error) { this.panel.failed(error); }
    };
    return button;
  }
  card(name) {
    const card = this.text('div', null, 'fk-entry'), title = this.text('div', null, 'fk-entry-title');
    title.append(this.text('strong', name));
    card.append(title);
    return { card, title };
  }
  actions(...buttons) {
    const row = this.text('div', null, 'fk-entry-actions');
    row.append(...buttons.filter(Boolean));
    return row;
  }
  openButton(revision) {
    return this.action('Open', () => {
      this.close();
      return this.panel.load(revision);
    });
  }

  /* The list */
  list(entries, recent, usage) {
    const list = this.text('div', null, 'fk-entries');
    list.append(...entries.map(entry => this.entryCard(entry)));
    if (!entries.length) list.append(this.text('p', 'Nothing saved yet. “Save as…” keeps a named copy in this browser.'));
    return [this.header(entries, usage), list, ...(this.panel.drafts ? [this.drafts()] : []), this.recent(recent)];
  }
  header(entries, usage) {
    const { panel } = this, atRisk = usage.persisted === false;
    const parts = [plural(entries.length, 'document'), `${usage.revisions} revisions`, formatBytes(usage.bytes)];
    if (usage.missing) parts.push(`${usage.missing} kept on 256t`);
    const warning = atRisk ? ' — the browser may evict it under storage pressure; export to keep it safe' : '';
    const header = this.text('div', null, 'fk-library-actions');
    header.append(
      this.action('Export…', () => panel.openExport(entries), 'library-export-open'),
      this.action('Import…', () => panel.openImport(), 'library-import-open'),
      this.text('p', parts.join(' · ') + warning, 'fk-library-usage'));
    if (usage.missing) header.append(this.action('Fetch all from 256t', button => panel.fetchAll(button), 'library-fetch-all'));
    if (atRisk) header.append(this.action('Ask to keep on this device', button => this.persist(button), 'library-persist'));
    return header;
  }
  async persist(button) {
    button.disabled = true;
    try {
      const kept = await this.library.persist();
      this.panel.status(kept ? 'This browser will keep the library.'
        : 'The browser did not grant persistent storage. Export to keep the library safe.');
    } finally { button.disabled = false; }
  }
  entryCard(entry) {
    const { card } = this.card(entry.name), description = excerpt(entry.description, 140);
    if (description) card.append(this.text('p', description, 'fk-entry-description'));
    card.append(this.text('p', `${plural(entry.count, 'revision')} · updated ${formatDate(entry.updated)}`, 'fk-entry-meta'), this.actions(
      this.openButton(entry.head),
      this.action('History', () => this.render(entry)),
      this.action('Details', () => this.openDetails(entry)),
      this.action('Delete', () => this.remove(entry))));
    return card;
  }
  openDetails(entry) {
    this.details ??= new DetailsDialog(this.panel);
    this.details.open(entry);
  }
  async remove(entry) {
    const { panel } = this;
    const message = `Delete “${entry.name}” and its ${plural(entry.count, 'saved revision')} from this browser? This cannot be undone.`;
    if (!await panel.choose({ title: 'Delete document', message, choices: DELETE_CHOICES })) return;
    await this.library.remove(entry.id);
    if (panel.bound?.id === entry.id) panel.unbind();
    panel.status(`Deleted “${entry.name}”.`);
    this.refresh();
  }
  drafts() {
    const section = this.text('div', null, 'fk-drafts');
    let drafts = [];
    try {
      drafts = this.panel.drafts.list();
    } catch { /* Unreadable drafts are not offered. */ }
    if (!drafts.length) return section;
    section.append(this.text('h3', 'Saved drafts'), ...drafts.map((doc, index) => {
      const label = excerpt(this.library.describe?.(doc), 60);
      return this.action(`Save draft ${index + 1} to library${label ? ` — ${label}` : ''}`, () => this.panel.openSaveAs({ doc }));
    }));
    return section;
  }
  recent(rows) {
    const section = this.text('div', null, 'fk-recent');
    section.append(this.text('h3', 'Recently opened'));
    if (!rows.length) {
      section.append(this.text('p', 'Links and CIDs you open appear here.'));
      return section;
    }
    section.append(...rows.map(row => this.recentCard(row)), this.action('Clear list', async () => {
      await this.library.clearRecent();
      this.refresh();
    }, 'library-clear-recent'));
    return section;
  }
  recentCard(row) {
    const card = this.text('div', null, 'fk-entry'), match = row.matches?.[0];
    const meta = [`opened ${formatDate(row.openedAt)}`, row.kind === 'cid' ? 'CID' : 'link', match ? `saved as “${match.entry.name}”` : null];
    card.append(
      this.text('p', row.title || `${row.cid.slice(0, 18)}…`, 'fk-entry-title'),
      this.text('p', meta.filter(Boolean).join(' · '), 'fk-entry-meta'),
      this.actions(this.action('Open', async () => {
        const { doc, recent } = await this.library.openRecent(row.id);
        this.close();
        await this.panel.showRecent(doc, recent);
      })));
    return card;
  }

  /* One document's history */
  history(entry, rows) {
    return [this.action('← Back', () => this.render(null)), this.text('h3', `History of “${entry.name}”`),
      ...rows.map(row => this.revisionCard(entry, row))];
  }
  revisionCard(entry, row) {
    const { card, title } = this.card(row.title || 'Untitled'), publishable = this.panel.store?.clientId && !row.publishedAt;
    const badges = { current: row.head, imported: row.kind === 'import', 'on 256t only': row.stored === false, published: row.publishedAt };
    for (const [badge, on] of Object.entries(badges)) if (on) title.append(' ', this.text('span', badge, 'fk-badge'));
    card.append(this.text('p', `${formatDate(row.savedAt)} · ${formatBytes(row.size ?? 0)}`, 'fk-entry-meta'), this.actions(
      this.openButton(row.id),
      publishable && this.panel.revisionPublishButton(row.id),
      !row.head && this.action('Delete', async () => {
        const message = 'Delete this revision from the history? This cannot be undone.';
        if (!await this.panel.choose({ title: 'Delete revision', message, choices: DELETE_CHOICES })) return;
        await this.library.removeRevision(row.id);
        await this.render(entry);
      })));
    return card;
  }
}
