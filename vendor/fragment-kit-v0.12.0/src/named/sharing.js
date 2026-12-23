import { namedLink } from '../core/named-link.js';
import { formatDate } from '../ui/words.js';
import { pathOf } from './view.js';

/** Who can open a name, invitations to it, and its earlier versions. `chosen()` is the name typed in the panel. */
export function createSharing({ named, view, link, clipboard, show, act, confirm, chosen }) {
  const { element, button, row, say } = view;
  const section = element('details', null, { className: 'fk-named-sharing' }), people = element('div');

  const copy = (label, text) => button(label, async event => {
    try {
      await clipboard.writeText(text);
      event.target.textContent = 'Copied';
    } catch { say('Copying is not allowed here. Select the text and copy it.'); }
  });
  function shown(label, value) {
    const { input, label: node } = view.field(label, { readonly: '' });
    input.value = value;
    return node;
  }
  /** A list whose items each end with a button. */
  function rows(label, items) {
    const list = element('ul', null, { 'aria-label': label, className: 'fk-connect-list' });
    list.append(...items.map(([text, action]) => {
      const item = element('li', text);
      item.append(action);
      return item;
    }));
    return list;
  }

  const removeButton = (target, { id, label }) => button('Remove', () => {
    confirm(`Remove “${label}” from ${pathOf(target)}? They keep any version they already loaded.`, 'Remove', () => void act('Removing…', async () => {
      await named.removeMember(target, id);
      await inspect(target);
      say(`Removed “${label}”.`);
    }));
  }, { 'aria-label': `Remove ${label}` });
  const inviteButton = target => button('Invite someone…', () => void act('Making an invitation…', async () => {
    const { invite, code } = await named.invite(target), address = namedLink(link, target, invite);
    people.replaceChildren(element('h3', `Invitation to ${pathOf(target)}`),
      element('p', 'Send the link and the code separately, for example the link by email and the code by text message. Together they let one account '
        + 'load and change this, so the code is never in the link. They work once, for 7 days.'),
      shown('Invitation link', address), row(copy('Copy link', address)), shown('Code', code), row(copy('Copy code', code)));
    say('Invitation made. The code is shown only now.');
  }));
  const leaveButton = target => button(`Leave ${pathOf(target)}…`, () => {
    confirm(`Leave ${pathOf(target)}? You will need a new invitation to come back.`, 'Leave', () => void act('Leaving…', async () => {
      await named.remove(target);
      people.replaceChildren();
      say(`You left ${pathOf(target)}.`);
    }));
  });
  const versionButton = (target, cid) => button('Put in editor', () => void act('Loading…', async () => {
    const doc = await named.version(cid);
    show(doc, { name: target, why: 'chosen' });
    named.changed(doc);
    say(`An earlier version is in the editor. ${pathOf(target)} is unchanged until you save.`);
  }));

  function access(target, { role, members, paidThrough }) {
    if (role !== 'owner') {
      return { summary: `${pathOf(target)} belongs to someone else, who shared it with you.`, nodes: [row(leaveButton(target))] };
    }
    const paid = paidThrough ? `, paid until ${new Date(paidThrough).toLocaleDateString()}` : '';
    const list = members.length ? rows('People', members.map(member => [`${member.label} `, removeButton(target, member)]))
      : element('p', 'Only your account can open it.');
    return { summary: `${pathOf(target)} is yours${paid}.`, nodes: [element('h3', 'People'), list, row(inviteButton(target))] };
  }
  async function inspect(target) {
    const alias = await named.get(target), address = namedLink(link, target), { summary, nodes } = access(target, alias);
    people.replaceChildren(element('p', summary), shown('Link for your own devices', address), row(copy('Copy link', address)), ...nodes);
    if (!alias.history.length) return;
    people.append(element('h3', 'Earlier versions'), rows('Earlier versions', alias.history.map(({ at, by, cid }) =>
      [`${at ? formatDate(at) : 'Earlier'} · ${by.you ? 'you' : by.label ?? 'owner'} `, versionButton(target, cid)])));
  }
  section.append(element('summary', 'Share, people and earlier versions'), button('Show people and versions', () => {
    const target = chosen();
    if (target) void act('Looking…', async () => {
      await inspect(target);
      say('');
    });
  }), people);
  return section;
}
