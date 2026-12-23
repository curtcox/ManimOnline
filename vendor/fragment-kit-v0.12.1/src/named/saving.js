import { money } from '../connect/ui/common.js';
import { onDate, pathOf } from './view.js';

const ROUNDS = 5; // how often one Save starts over because the name keeps moving
export const samePayload = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Saves the editor's document under a name. Another version saved meanwhile is combined with it and said so, or
 * the person chooses; nothing is overwritten unseen. `act(label, work)` runs one action at a time and `confirm`
 * asks before a cost.
 */
export function createSaving({ named, view, getDocument, show, describe, noun, act, confirm, onDone }) {
  const { element, button, row, say } = view;
  const person = by => by.you ? 'You, on another device or tab,' : by.label ? `“${by.label}”` : `The ${noun}’s owner`;

  /** `cameIn` is what was combined so far, when an earlier round found another version. */
  async function save(target, options = {}, round = 0, cameIn = null) {
    const doc = getDocument(), result = await named.save(target, doc, options), path = pathOf(target);
    const edited = () => !samePayload(getDocument(), doc);
    if (result.status === 'new') {
      const cost = money(result.cost);
      confirm(`${path} is a new name on your HashBin account. Creating it costs ${cost}: ${result.months} months of the name and this first version. `
        + "Later saves cost a cent or so each. Anyone who gets a saved version's address can read it.", `Create ${path} for ${cost}`,
      () => void act('Creating…', () => save(target, { create: true, confirmedCost: result.cost })));
      return;
    }
    if (result.status === 'price') {
      confirm(`This version costs ${money(result.cost)} to save.`, `Save for ${money(result.cost)}`,
        () => void act('Saving…', () => save(target, { confirmedCost: result.cost }, round, cameIn)));
      return;
    }
    if (result.status === 'changed') {
      await combine({ target, options, round, cameIn, result, edited });
      return;
    }
    if (edited()) named.changed(getDocument());
    if (cameIn) showCombined(path, cameIn);
    else if (result.status === 'same') say(`${path} already holds exactly this.`);
    else say(result.created ? `Created ${path} and saved it.` : `Saved ${path}.`);
    onDone({ action: 'saved', name: target });
  }
  async function combine({ target, options, round, cameIn, result, edited }) {
    if (round >= ROUNDS) {
      say(`${pathOf(target)} keeps changing. Your changes are here and not saved; try again in a moment.`);
      return;
    }
    const again = combined => save(target, options, round + 1, combined);
    // Typed while the answer was on its way: look again with what is there now.
    if (edited()) {
      await again(cameIn);
      return;
    }
    if (!result.clean) {
      showConflict(target, result, options);
      return;
    }
    const changes = await describe(result.base, result.theirs);
    if (edited()) {
      await again(cameIn);
      return;
    }
    named.adopt(result, result.merged);
    show(result.merged, { name: target, why: 'combined' });
    say('Combining…');
    await again({ by: result.by, at: result.at, changes: [...(cameIn?.changes ?? []), ...changes] });
  }
  function showCombined(path, { by, at, changes }) {
    const alert = view.alert(`${path} had changed`, 'fk-named-merged');
    alert.body.append(element('p', `${person(by)} saved ${path}${onDate(at)}, after you loaded it. `
      + 'Nothing was lost: both sets of changes were combined and saved.'));
    if (changes.length) alert.body.append(element('h3', 'What came in'), view.lines('What came in', changes));
    alert.body.append(row(button('OK', () => alert.dialog.close())));
    alert.open();
    say(`Saved ${path}, combined with changes made elsewhere.`);
  }

  function versions(mine, theirs) {
    const pair = element('div', null, { className: 'fk-named-pair' });
    for (const [label, text] of [['Yours', mine], ['Theirs', theirs]]) {
      const side = element('div');
      side.append(element('h3', label), element('pre', text || '(removed)', { 'aria-label': label, tabindex: '0' }));
      pair.append(side);
    }
    return pair;
  }
  /** Two versions that cannot be combined without someone deciding. Nothing has been saved. */
  function showConflict(target, result, options) {
    const path = pathOf(target), alert = view.alert(`${path} needs you to choose`, 'fk-named-conflict');
    const settle = async (doc, why) => {
      alert.dialog.close();
      named.adopt(result, doc);
      show(doc, { name: target, why });
      await act('Saving…', () => save(target, options));
    };
    const attempt = run => async () => {
      try {
        await run();
      } catch (error) {
        alert.dialog.close();
        view.showError(error);
      }
    };
    const pick = prefer => attempt(async () => settle(await result.settle(prefer), 'chosen'));
    const notNow = () => button('Not now', () => alert.dialog.close());
    const editByHand = attempt(async () => {
      const start = await result.settle('both');
      const editor = view.field('Edit, then save. Where you both changed something, yours comes first, then theirs.',
        { 'aria-label': 'Combined text', rows: '14', spellcheck: 'false' }, 'textarea');
      editor.input.value = start.src;
      alert.body.replaceChildren(editor.label, row(
        button(`Save to ${path}`, () => void settle({ ...start, src: editor.input.value }, 'chosen'), { className: 'fk-connect-confirm' }), notNow()));
      editor.input.focus();
    });
    const { by, at, known, conflicts } = result;
    alert.body.append(element('p', known
      ? `${person(by)} saved ${path}${onDate(at)}, after you loaded it. ${result.reason ?? 'You both changed the same things.'} Nothing has been saved yet.`
      : `${path} already holds a version that yours was not made from, saved ${by.you ? 'by you' : `by ${person(by)}`}${onDate(at)}. `
        + 'Nothing has been saved yet.'));
    if (conflicts.length) {
      alert.body.append(...conflicts.map(({ mine, theirs }) => versions(mine.join('\n'), theirs.join('\n'))),
        element('p', 'Changes that do not clash are combined whichever you choose.'));
    } else alert.body.append(versions(result.mine.src, result.theirs.src));
    alert.body.append(row(button('Keep mine', pick('mine')), button('Keep theirs', pick('theirs')), button('Edit by hand…', editByHand), notNow()));
    say(`${path} was changed elsewhere, and the two versions could not be combined. Not saved.`);
    alert.open();
  }
  return save;
}
