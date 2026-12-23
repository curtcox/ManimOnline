import { createDialog } from '../ui/dialog.js';
import { LibraryError } from './backends.js';

/** Saves a document under a name, or as a new revision of the document that already has the name. */
export class SaveAsDialog {
  constructor(panel) {
    this.panel = panel;
    this.staged = null; // A document other than the one in the editor, such as a draft.
    const { element, button } = panel.elements;
    this.ui = createDialog('Save to library', { id: 'library-save-as-dialog', document: panel.document });
    this.name = element('input', null, {
      type: 'text', id: 'library-save-as-name', placeholder: 'Name (optional)', 'aria-label': 'Document name', maxlength: 120,
    });
    this.description = element('textarea', null, {
      id: 'library-save-as-description', placeholder: 'Description (optional)', 'aria-label': 'Document description', rows: 3,
    });
    this.message = element('p', '', { role: 'status', id: 'library-save-as-status' });
    this.confirm = button('Save to library', 'library-save-as-confirm');
    this.confirm.onclick = () => this.commit();
    this.ui.body.append(
      element('p', 'Names and descriptions stay in this browser. They are shared only inside a library export you choose to make.'),
      this.name, this.description, this.message, this.confirm);
  }
  open({ doc = null, name = '', description = '' } = {}) {
    this.staged = doc;
    this.name.value = name;
    this.description.value = description;
    this.message.textContent = '';
    this.confirm.disabled = false;
    this.ui.open();
    this.name.focus();
  }
  async commit() {
    if (this.confirm.disabled) return;
    const { library } = this.panel, fromEditor = !this.staged, doc = this.staged ?? this.panel.getSnapshot();
    this.confirm.disabled = true;
    try {
      const { entry } = await library.saveAs({ doc, name: this.name.value, description: this.description.value });
      this.finish(entry, fromEditor, 'Saved as');
    } catch (error) {
      this.confirm.disabled = false;
      const taken = error instanceof LibraryError && error.code === 'exists' && error.entry;
      if (taken) await this.addRevision(taken, doc, fromEditor);
      else this.panel.showProblem(this.message, error);
    }
  }
  async addRevision(entry, doc, fromEditor) {
    const { library } = this.panel;
    const add = await this.panel.choose({
      title: 'Name already used',
      message: `“${entry.name}” already exists. Add this as a new revision of that document?`,
      choices: [{ label: `Add revision to “${entry.name}”`, value: true }, { label: 'Choose another name', value: null }],
    });
    if (!add) return;
    try {
      if (this.description.value) await library.update(entry.id, { description: this.description.value });
      const { revision } = await library.save({ doc, entry: entry.id, expectedHead: entry.head, parent: entry.head });
      this.finish({ ...entry, head: revision.id }, fromEditor, 'Saved to');
    } catch (error) { this.panel.showProblem(this.message, error); }
  }
  finish(entry, fromEditor, verb) {
    this.staged = null;
    this.ui.dialog.close();
    if (fromEditor) this.panel.bind(entry);
    this.panel.refreshStatus();
    this.panel.status(`${verb} “${entry.name}”.`);
  }
}
