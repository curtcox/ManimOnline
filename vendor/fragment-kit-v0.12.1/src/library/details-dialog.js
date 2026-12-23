import { createDialog } from '../ui/dialog.js';

/** Changes a saved document's name and description. */
export class DetailsDialog {
  constructor(panel) {
    this.panel = panel;
    const { element, button } = panel.elements;
    this.ui = createDialog('Document details', { id: 'library-details-dialog', document: panel.document });
    this.name = element('input', null, { type: 'text', id: 'library-details-name', 'aria-label': 'Document name', maxlength: 120 });
    this.description = element('textarea', null, { id: 'library-details-description', 'aria-label': 'Document description', rows: 4 });
    this.message = element('p', '', { role: 'status' });
    this.confirm = button('Save details', 'library-details-confirm');
    this.ui.body.append(
      element('p', 'Names and descriptions stay in this browser. Changing them does not add a revision. An empty name is generated again.'),
      this.name, this.description, this.message, this.confirm);
  }
  open(entry) {
    this.name.value = entry.name;
    this.description.value = entry.description;
    this.message.textContent = '';
    this.confirm.onclick = () => this.commit(entry);
    this.ui.open();
    this.name.focus();
  }
  async commit(entry) {
    const { panel } = this;
    this.confirm.disabled = true;
    try {
      const { name } = await panel.library.update(entry.id, { name: this.name.value, description: this.description.value });
      if (panel.bound?.id === entry.id) {
        panel.bound.name = name;
        panel.refreshStatus();
      }
      this.ui.dialog.close();
      panel.status('Details saved.');
      panel.refreshList();
    } catch (error) { panel.showProblem(this.message, error); }
    this.confirm.disabled = false;
  }
}
