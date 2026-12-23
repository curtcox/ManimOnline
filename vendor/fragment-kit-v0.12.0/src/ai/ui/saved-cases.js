import { createElements } from '../../ui/dialog.js';
import { parseSuite } from '../eval/suite.js';

const KEY = 'ai:cases';

/**
 * The person's own comparison cases, kept on this device and left out of comparisons until they are ticked.
 * `suite()` is the app's suite with any included cases; `onChange` runs when it changes and may be async.
 */
export function createSavedCases({ suite: siteSuite, type, storage, say, onChange, document }) {
  const { element, button, labelled } = createElements(document);
  const list = element('div'), include = element('input', null, { type: 'checkbox', 'aria-label': 'Include my saved cases' });
  let cases = [], suite = siteSuite;
  try {
    const saved = storage?.getItem(KEY);
    if (saved) cases = parseSuite(saved, type).cases.map(item => ({ ...item, private: true }));
  } catch { say('Saved cases could not be read. They have not been included.'); }

  function store(next) {
    if (!storage) throw new Error('Local storage is unavailable.');
    const saved = { ...siteSuite, cases: next };
    if (next.length) {
      parseSuite(saved, type);
      storage.setItem(KEY, JSON.stringify(saved));
    } else storage.removeItem(KEY);
    cases = next;
    render();
  }
  function render() {
    list.replaceChildren(...cases.map(item => {
      const row = element('p', item.request ?? item.id), remove = button('Remove saved case');
      remove.onclick = () => {
        try {
          store(cases.filter(({ id }) => id !== item.id));
          void refresh();
        } catch (error) { say(error.message); }
      };
      row.append(remove);
      return row;
    }));
  }
  async function refresh() {
    try {
      suite = parseSuite({ ...siteSuite, cases: [...siteSuite.cases, ...(include.checked ? cases : [])] }, type);
      await onChange();
    } catch (error) {
      include.checked = false;
      suite = siteSuite;
      say(error.message);
    }
  }
  include.onchange = refresh;
  render();
  return Object.freeze({
    nodes: [
      element('p', 'Saved cases contain your document and request. They stay on this device, use exact document matching, '
        + 'and are excluded from report export.'),
      labelled(include, ' Include my saved cases in this comparison'), list,
    ],
    suite: () => suite,
    async add(added) {
      store([...cases, ...added]);
      await refresh();
    },
  });
}
