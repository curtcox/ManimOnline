import { createElements } from '../../ui/dialog.js';
import { compareChanges } from '../change/compare.js';
import { parseSuite, validateReferences } from '../eval/suite.js';

const pointerTo = key => `/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;

/** A case that passes only when a model makes exactly the accepted document. */
const exactCase = ({ base, good, request }) => ({
  id: `my-${crypto.randomUUID()}`,
  kind: 'change',
  private: true,
  base,
  request,
  checks: Object.entries(good).map(([key, value]) => ({ type: 'fieldEquals', path: pointerTo(key), value })),
  reference: { good, bad: base },
});

/** Asks each selected model for the same change to the person's own document, without naming who proposed what. */
export function createOwnComparison({ ai, type, suite, cases, storage, getSnapshot, getFingerprint, onApply, urlState, say, results, start, document }) {
  const { element, button } = createElements(document);
  const request = element('textarea', null, {
    'aria-label': 'My comparison request', placeholder: 'Describe a change to compare on your own document',
  });
  const compare = button('Compare my request');

  function showEntry(entry, { base, request: asked }) {
    const section = element('section'), heading = element('h3', `Model ${entry.label}`), text = element('pre', entry.proposal?.diff ?? entry.error);
    const accept = button(`Accept ${entry.label}`), reveal = button(`Reveal ${entry.label}`);
    const save = button(`Save ${entry.label} as a local case`, null, { 'data-ai-save-case': '' });
    text.style.whiteSpace = 'pre-wrap';
    text.style.overflowWrap = 'anywhere';
    accept.disabled = save.disabled = !entry.proposal;
    reveal.onclick = () => {
      heading.textContent = entry.model;
    };
    accept.onclick = () => {
      try {
        entry.accept();
        storage?.setItem(`ai:vote:${Date.now()}`, JSON.stringify({ model: entry.model, accepted: true }));
        say('Selected proposal accepted. Preference saved locally.');
        for (const node of results.querySelectorAll('button')) node.disabled = true;
      } catch (error) { say(error.message); }
    };
    save.onclick = async () => {
      try {
        const good = structuredClone(entry.proposal.document);
        const checked = parseSuite({ ...suite, cases: [exactCase({ base, good, request: asked })] }, type);
        await validateReferences(checked, type);
        await cases.add(checked.cases);
        save.disabled = true;
        say('Case saved on this device. Its document and request are private.');
      } catch (error) { say(error.message); }
    };
    section.append(heading, text, accept, reveal, save);
    results.append(section);
  }
  compare.onclick = async () => {
    const run = start();
    if (!run) return;
    results.replaceChildren();
    const asked = { base: structuredClone(getSnapshot()), request: request.value };
    try {
      const { entries } = await compareChanges({ ai, type, request: asked.request, ...run, getSnapshot, getFingerprint, onApply, urlState });
      for (const entry of entries) showEntry(entry, asked);
      say('Blind proposals ready. Review each change before accepting.');
    } catch (error) { say(error.message); }
  };
  return [
    element('p', 'This sends your current document to each selected destination. Proposals and your preference stay on this device.'),
    request, compare,
  ];
}
