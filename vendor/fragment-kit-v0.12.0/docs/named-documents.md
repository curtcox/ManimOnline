# Named documents

Part of the [runtime contracts](contracts.md).

`src/named/index.js` keeps documents under a HashBin name (`/groceries`) that any of a person's
devices, and accounts they invite, can load and save. It needs `config.services` with `hashbin`
and the actions `content:write`, `aliases:read`, `aliases:write`, `aliases:purchase` and, to
share, `aliases:share`. Saving and loading are always explicit; nothing is contacted by opening
a page or a link.

`createNamedDocuments({services, store, storage, merge?, confirmUpTo?, months?, onChange?})` has no UI.
`open(name)` → `{doc, alias, attach}`; call `attach()` once the document is on screen.
`save(name,doc,{create?,confirmedCost?})` resolves with a `status`: `saved`, `same`, `new` (the
name does not exist; ask, then pass `create: true` and the cost), `price` (dearer than
`confirmUpTo` USD, the price agreed to in advance) or `changed`. `changed` means the name holds a
version this document was not made from, and that nothing was saved: it carries `theirs`, `base`,
`by`, `at`, `known` (whether the starting version is known), `merged`, `clean`, `conflicts`,
`reason` and `settle('mine'|'theirs'|'both')`. `adopt(result, doc)` accepts a document as made from
the version found; saving again then replaces that version. Every save sends the version it
started from (`expected`), so a save that loses a race is refused by HashBin and reported the same
way. The app calls `changed(doc)` on edits and `opened(doc)` when another document is shown;
`opened` takes a name up again when the document is exactly what this device last had under it.
The names, starting versions and latest text of ten documents are kept in prefixed storage.

`createNamedPanel({named, services, storage, container, getDocument, show, link, noun?, describe?})`
is the UI: Load, Save, the account's names, invitations, people, earlier versions, and the
connection. A save that meets someone else's is combined when the changes do not clash, and an
alert says who changed it and what came in. When they clash, an alert shows both versions and the
person chooses theirs, yours, or editing by hand; until then nothing is saved. `describe(before,
after)` lists a side's changes as lines of text.

`mergeText(base, mine, theirs, {prefer?, once?})` → `{text, clean, conflicts}` merges line by line
for documents whose lines are separate items: changes to neighbouring lines are separate,
additions at one place are both kept (theirs first; `once` keeps one copy of a line both added),
and only different changes to the same line clash. `mergeDocuments({base, mine, theirs})` does that
for `src` and merges the other fields by value. A format whose lines depend on each other should
pass its own `merge` and check the result.

`#n1.<name>` links to a name and `#n1.<name>~<invitation>` invites to one. `createUrlState({named:
true})` parses them as `{kind: 'named', name, invite}`; without it they are read as before. `namedLink`,
`documentName` and `parseNamedFragment` write, clean up and check them. The app shows its panel with
`panel.open(intent)` and waits for a click.

## Names on HashBin

What `services.hashbin.aliases` offers beyond `list`, `resolve`, `create` and `point`.

`aliases.point(name,cid,{expected})`: HashBin refuses the change when the name no longer points there:
code `conflict`, `detail: 'alias_changed'` and `current: {cid, changedAt, changedBy}`.

`aliases.get(name)` is where a personal or joined name points now, with `role`, `shared`,
`changedAt`, `changedBy` (`{you, label}`), up to 20 earlier versions in `history`, and for the owner
`members` and `openInvites`. `aliases.remove(name)` deletes a name, or leaves a joined one. With
`aliases:share`, `aliases.invite(name)` → `{invite, code, expiresAt}`, `aliases.join(invite,code,
label,{name?})` and `aliases.removeMember(name,id)`; `invite` may go in a link and `code`, a
secret, must not. `aliases.list()` also has `joined`, the names other accounts shared. Labels are
other people's text: show them as text.
