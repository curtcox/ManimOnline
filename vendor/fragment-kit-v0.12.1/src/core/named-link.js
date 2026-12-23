import { ALIAS_NAME } from './cid.js';

/**
 * `#n1.<name>` names a document kept under a HashBin name, and `#n1.<name>~<invitation>` invites
 * someone to one. Names mean something only on the account that has them, so such a link carries no
 * document, and opening it loads nothing: the app offers to, and the person decides.
 *
 * The invitation part says where the name is. The one-time code that goes with it is a secret and is
 * never put in a link (PRINCIPLES.md §5.7).
 */
export const DOCUMENT_NAME = ALIAS_NAME;
/** Where a shared name is: HashBin's invitation without its one-time code. */
export const INVITATION = /^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,1000}$/;

/** The name in what a person typed: `/Groceries`, `groceries` and ` /groceries ` are one name. Null if it is not one. */
export function documentName(input) {
  if (typeof input !== 'string' || input.length > 200) return null;
  const name = input.trim().replace(/^\//, '').toLowerCase().replace(/\s+/g, '-');
  return DOCUMENT_NAME.test(name) && !name.includes('..') ? name : null;
}
export function parseNamedFragment(fragment) {
  const [name, invite, ...rest] = fragment.replace(/^#?n1\./, '').split('~');
  if (rest.length || documentName(name) !== name || (invite !== undefined && !INVITATION.test(invite))) throw new Error('Invalid link to a named document.');
  return { name, invite: invite ?? null };
}
/** A link to `name`, at `base` without its query or fragment. */
export function namedLink(base, name, invite = null) {
  const url = new URL(base);
  url.search = '';
  url.hash = `n1.${name}${invite === null ? '' : `~${invite}`}`;
  parseNamedFragment(url.hash);
  return url.href;
}
