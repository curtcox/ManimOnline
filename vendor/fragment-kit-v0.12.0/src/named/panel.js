import { money } from '../connect/ui/common.js';
import { createConnectPanel } from '../connect/ui/consent.js';
import { textChanges } from '../core/merge.js';
import { documentName } from '../core/named-link.js';
import { plural } from '../ui/words.js';
import { createSaving, samePayload } from './saving.js';
import { createSharing } from './sharing.js';
import { createNamedView, onDate, pathOf } from './view.js';

const CONSENT = 'named:consent';
const SHOWN = 20;

/** Lines that arrived and left, for "what came in". An app can describe its own documents better. */
export function describeChanges(before, after) {
  const { added, removed } = textChanges(before.src, after.src);
  const describe = (verb, lines) => lines.filter(line => line.trim()).map(line => `${verb}: ${line.trim()}`);
  const lines = [...describe('Added', added), ...describe('Removed', removed)];
  return lines.length > SHOWN ? [...lines.slice(0, SHOWN), `… and ${lines.length - SHOWN} more`] : lines;
}

/**
 * Save, load and share documents by name, in a container the app provides. Nothing is contacted until a click.
 *
 * `getDocument()` returns the editor's document and `show(doc, {name, why})` puts one in the editor (`why` is
 * `loaded`, `combined` or `chosen`); the app keeps Back or undo working. `link` is the page address named links
 * start from. `describe(before, after)` lists what a side changed, as lines of text, and may be async.
 */
export function createNamedPanel({ named, services, storage, container, getDocument, show, link, noun = 'document', describe = describeChanges,
  document = globalThis.document, clipboard = globalThis.navigator?.clipboard, onDone = () => {} }) {
  const view = createNamedView(document), { element, button, row, say, status } = view;
  const section = element('section', null, { className: 'fk-connect fk-named', 'aria-label': `Named ${noun}s` });
  container.append(section);
  if (!named) {
    section.append(element('p', services?.reason ?? `Named ${noun}s are not available here.`, { className: 'fk-connect-status' }));
    return { section, open() {}, refresh() {}, destroy: () => section.remove() };
  }
  const ask = element('div', null, { className: 'fk-named-ask', role: 'group', 'aria-label': 'Confirm', hidden: '' });
  const heading = element('p', '', { className: 'fk-named-current' });
  const name = view.field('Name', {
    autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': `Name of the ${noun}`, placeholder: '/groceries', maxlength: '64',
  });
  let busy = false, invitation = null, waiting = null;

  /* Connection: consent once, then this device stays approved until it is forgotten or the approval ends. */
  const wanted = () => JSON.stringify(services.describe().destinations.map(({ origin, actions }) => [origin, actions]));
  function consented() {
    try {
      return storage.getItem(CONSENT) === wanted();
    } catch {
      return false;
    }
  }
  function rememberConsent(on) {
    try {
      if (on) storage.setItem(CONSENT, wanted());
      else storage.removeItem(CONSENT);
    } catch { /* Without storage it asks again next time. */ }
  }
  async function connected() {
    if ((await services.status()).connected) return true;
    if (!consented()) return false;
    await services.connect({ consented: true });
    return true;
  }

  /* One action at a time */
  function hold() {
    busy = true;
    section.setAttribute('aria-busy', 'true');
    for (const control of section.querySelectorAll('button, input')) if (!control.disabled) {
      control.disabled = true;
      control.dataset.fkHeld = '';
    }
  }
  function release() {
    busy = false;
    section.removeAttribute('aria-busy');
    for (const control of section.querySelectorAll('[data-fk-held]')) {
      control.disabled = false;
      delete control.dataset.fkHeld;
    }
  }
  /** Runs `work`. Without a connection it asks for one, then carries on with what was asked. */
  async function act(label, work) {
    if (busy) return;
    clear();
    hold();
    say(label);
    try {
      if (await connected()) await work();
      else {
        waiting = [label, work];
        say('Connect this device first. You do this once.');
        connection.open();
      }
    } catch (error) { view.showError(error); }
    release();
    refresh();
  }
  function clear() {
    ask.hidden = true;
    ask.replaceChildren();
  }
  /** Asks before `run`; `other` is a second choice as `[label, run]`. */
  function confirm(text, label, run, other) {
    const choice = (choiceLabel, action, attributes) => button(choiceLabel, () => {
      clear();
      action();
    }, attributes);
    const go = choice(label, run, { className: 'fk-connect-confirm' });
    ask.hidden = false;
    ask.replaceChildren(element('p', text), row(go, ...(other ? [choice(...other)] : []), choice('Cancel', () => say('Cancelled.'))));
    say('');
    queueMicrotask(() => go.focus());
  }

  /* The name */
  const setName = target => {
    name.input.value = pathOf(target);
  };
  function chosen() {
    const target = documentName(name.input.value);
    if (target) {
      setName(target);
      return target;
    }
    say('Use a name like /groceries: letters, numbers, dots and dashes.');
    name.input.focus();
    return null;
  }
  const save = createSaving({ named, view, getDocument, show, describe, noun, act, confirm, onDone });
  const saveTo = target => act(`Saving ${pathOf(target)}…`, () => save(target));
  const loadFrom = target => act(`Loading ${pathOf(target)}…`, () => load(target));
  async function load(target) {
    const before = getDocument(), { doc, alias, attach } = await named.open(target), { current } = named;
    const put = () => {
      show(doc, { name: target, why: 'loaded' });
      attach();
      setName(target);
      say(`Loaded ${pathOf(target)}${alias.changedAt ? `, last saved${onDate(alias.changedAt)}` : ''}.`);
      onDone({ action: 'loaded', name: target });
    };
    if (samePayload(getDocument(), before) && (!current?.changed || samePayload(doc, before))) {
      put();
      return;
    }
    const text = `You have changes to ${pathOf(current?.name ?? target)} that are not saved. Loading ${pathOf(target)} replaces what is in the editor.`;
    confirm(text, 'Load anyway', () => {
      put();
      refresh();
    }, current?.name === target ? ['Save, combining both', () => void act('Saving…', () => save(target))] : undefined);
  }
  const withName = run => () => {
    const target = chosen();
    if (target) void run(target);
  };
  const loadButton = button('Load', withName(loadFrom)), saveButton = button('Save', withName(saveTo));
  name.input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    loadButton.click();
  });
  name.input.addEventListener('input', clear);

  const mine = element('ul', null, { className: 'fk-named-list', 'aria-label': `My ${noun}s` });
  const listButton = button(`My ${noun}s`, () => void act('Looking…', async () => {
    const names = await named.list();
    mine.replaceChildren(...names.map(item => {
      const entry = element('li');
      entry.append(button(pathOf(item.name), () => {
        setName(item.name);
        void loadFrom(item.name);
      }), ...(item.shared ? [' shared with you'] : []));
      return entry;
    }));
    say(names.length ? `${plural(names.length, 'name')} on your account.` : 'No names yet. Type one, such as /groceries, and choose Save.');
  }));
  const sharing = createSharing({ named, view, link, clipboard, show, act, confirm, chosen });

  /* An invitation someone opened */
  const joining = element('div', null, { className: 'fk-named-join', hidden: '' }), joinText = element('p');
  const code = view.field('Code you were given', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '20' });
  const label = view.field('Your name, as the others will see it', { autocomplete: 'nickname', maxlength: '40' });
  const join = button('Join', () => {
    const target = chosen(), invite = invitation, missing = [code, label].find(({ input }) => !input.value.trim());
    if (!target || !invite) return;
    if (missing) {
      say('Type the code and your name.');
      missing.input.focus();
      return;
    }
    void act('Joining…', async () => {
      await named.join(invite, code.input.value, label.input.value, { name: target });
      invitation = null;
      code.input.value = '';
      joining.hidden = true;
      await load(target);
    });
  }, { className: 'fk-connect-confirm' });
  joining.append(element('h3', 'You were invited'), joinText, code.label, label.label, row(join));

  const account = element('details', null, { className: 'fk-named-account' }), upTo = money(named.confirmUpTo);
  account.append(element('summary', 'Connection and cost'),
    element('p', `Named ${noun}s are kept on ${services.hosts?.hashbin ?? 'hashbin.org'}, on your account. Saving a new version costs up to ${upTo}, `
      + 'taken from your balance there; anything dearer asks first. Loading is free.'));
  section.append(heading, joining, name.label, row(loadButton, saveButton, listButton), ask, status, mine, sharing, account);
  const connection = createConnectPanel({
    services, container: account, document,
    paidNote: `Saving a new version costs up to ${upTo} each time without asking again. Anything dearer, and creating a name, shows its price first.`,
    onError(error) {
      waiting = null;
      view.showError(error);
    },
    onChange(on) {
      const next = on ? waiting : null;
      waiting = null;
      rememberConsent(on);
      if (next) void act(...next);
      else say(on ? 'Connected.' : 'Disconnected.');
    },
  });

  function refresh() {
    const { current } = named;
    if (!current) {
      heading.textContent = `This ${noun} has no name yet.`;
      return;
    }
    const shared = current.role === 'member' ? ', shared with you' : '';
    heading.textContent = `Open now: ${pathOf(current.name)}${shared}. ${current.changed ? 'You have changes that are not saved.' : 'No unsaved changes.'}`;
  }
  refresh();
  return {
    section, refresh,
    /** Fill in what a named link said. Nothing is contacted: the person chooses Load or Join. */
    open({ name: target, invite = null } = {}) {
      clear();
      invitation = invite;
      joining.hidden = !invite;
      if (target) setName(target);
      else if (named.current && !name.input.value) setName(named.current.name);
      if (invite) {
        joinText.textContent = `Someone shared a ${noun} they call ${pathOf(target)} with you. Type the code they gave you. `
          + 'It will be on your account under the name below, which you can change.';
        say('');
      } else if (target) say(`Choose Load to open ${pathOf(target)} from your account.`);
      refresh();
    },
    save() {
      const target = named.current?.name;
      if (!target) return false;
      setName(target);
      void saveTo(target);
      return true;
    },
    destroy() {
      connection.destroy();
      section.remove();
    },
  };
}
