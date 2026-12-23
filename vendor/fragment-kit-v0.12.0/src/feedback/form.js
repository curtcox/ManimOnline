import { REPORT_LIMITS, redactSensitive } from './schema.js';

/** Which fields belong to each kind of report, by their name in the report's `details`. */
const DETAILS = {
  bug: { stepsToReproduce: 'steps', expected: 'expected', actual: 'actual' },
  feature: { useCase: 'useCase', acceptanceCriteria: 'criteria' },
};
const ALL_DETAILS = Object.values(DETAILS).flatMap(Object.entries);

/** The part of the feedback panel the reader writes: the kind of report, its title, notes and details. */
export function createReportForm({ element, labelled }, { onChange }) {
  const section = element('div', null, { className: 'fk-feedback-section' });
  const kindRow = element('div', null, { className: 'fk-feedback-row', role: 'radiogroup', 'aria-label': 'Report type' });
  const bugRadio = element('input', null, { type: 'radio', name: 'feedback-kind', value: 'bug', id: 'feedback-kind-bug' });
  const featureRadio = element('input', null, { type: 'radio', name: 'feedback-kind', value: 'feature', id: 'feedback-kind-feature' });
  bugRadio.checked = true;
  kindRow.append(labelled(bugRadio, 'Bug report'), labelled(featureRadio, 'Feature request'));

  const line = (id, placeholder, label, maxlength) =>
    element('input', null, { type: 'text', id, placeholder, 'aria-label': label, maxlength: String(maxlength) });
  const area = (id, label, placeholder = label, rows = '2') => element('textarea', null, { id, rows, placeholder, 'aria-label': label });
  const fields = {
    title: line('feedback-title', 'Short title (e.g., Export fails on empty document)', 'Report title', REPORT_LIMITS.titleChars),
    summary: line('feedback-summary', 'Optional concise summary', 'Report summary', REPORT_LIMITS.summaryChars),
    notes: area('feedback-notes', 'Notes', 'Describe what happened or what you would like added…', '4'),
    steps: area('feedback-steps', 'Steps to reproduce'),
    expected: area('feedback-expected', 'Expected behavior'),
    actual: area('feedback-actual', 'Actual behavior'),
    useCase: area('feedback-usecase', 'Use case', 'Use case / motivation'),
    criteria: area('feedback-criteria', 'Acceptance criteria'),
  };
  const disclosure = element('details', null);
  disclosure.append(element('summary', 'Structured details (optional)'), ...ALL_DETAILS.map(([, field]) => fields[field]));
  section.append(kindRow, fields.title, fields.summary, fields.notes, disclosure);

  const kind = () => featureRadio.checked ? 'feature' : 'bug';
  function showDetails() {
    for (const [group, names] of Object.entries(DETAILS)) for (const field of Object.values(names)) fields[field].hidden = group !== kind();
  }
  for (const radio of [bugRadio, featureRadio]) radio.onchange = () => {
    showDetails();
    onChange();
  };
  for (const field of Object.values(fields)) field.oninput = onChange;

  const capture = () => Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value]));
  function restore(values) {
    for (const [name, field] of Object.entries(fields)) field.value = values[name] ?? '';
  }
  let filledTitle = '', filledActual = '';
  return Object.freeze({
    section,
    setKind(next) {
      (next === 'feature' ? featureRadio : bugRadio).checked = true;
      showDetails();
    },
    /** What was written, as the fields of a report. */
    read() {
      const details = {};
      for (const [name, field] of Object.entries(DETAILS[kind()])) if (fields[field].value.trim()) details[name] = fields[field].value.trim();
      return { kind: kind(), title: fields.title.value.trim(), summary: fields.summary.value.trim(), notes: fields.notes.value, details };
    },
    capture,
    restore,
    /** Shows a report's words in place of the ones in the form. */
    write({ title, summary, notes, details }) {
      restore({ title, summary, notes, ...Object.fromEntries(ALL_DETAILS.map(([name, field]) => [field, details?.[name]])) });
    },
    /** Fills in an error. Words the reader typed stay; an error filled in earlier is replaced. */
    fillError(title, text) {
      if (!fields.title.value.trim() || fields.title.value === filledTitle) {
        fields.title.value = filledTitle = redactSensitive(title).text.slice(0, REPORT_LIMITS.titleChars);
      }
      const typed = fields.actual.value === filledActual ? '' : fields.actual.value.trim();
      filledActual = redactSensitive(text).text;
      fields.actual.value = typed ? `${typed}\n\n${filledActual}` : filledActual;
    },
    focusTitle: () => fields.title.focus(),
    focusNotes() {
      disclosure.open = true;
      fields.notes.focus();
    },
  });
}
