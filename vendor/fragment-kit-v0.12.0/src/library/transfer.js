import { bytes } from '../core/bytes.js';
import { cidLength, computeCID } from '../core/cid.js';
import { LibraryError } from './backends.js';
import { CATALOG_FORMAT, CATALOG_MODES, parseCatalog } from './catalog.js';
import { LIBRARY_LIMITS, nameKey, suggestName } from './names.js';

/** An entry as apps see it, without its lookup key. */
export const publicEntry = entry => {
  const { nameKey: _, ...rest } = entry;
  return rest;
};

export const IMPORT_CHOICES = Object.freeze({
  new: ['import', 'skip'], conflict: ['merge-local', 'merge-imported', 'copy', 'skip'],
  same: ['skip', 'merge-local', 'merge-imported', 'copy'],
});

/** Library exports and imports. `store` is what the library gives them: transactions, naming, the clock and new ids. */
export function createTransfer({ config, type, app, documents, describe, store: { read, write, clock, id, freeName, claim } }) {
  const previews = new WeakMap();
  const everything = () => read(['entries', 'revisions', 'blobs'], async ops => ({
    entries: await ops.all('entries'), revisions: await ops.all('revisions'), stored: new Set(await ops.keys('blobs')),
  }));
  return {
    async exportCatalog({ mode = 'self-contained', entries: selected, omitUnpublished = false } = {}) {
      if (!CATALOG_MODES.includes(mode)) throw new LibraryError('invalid', 'Choose an export form.');
      const data = await everything();
      const chosen = data.entries.filter(entry => !selected || selected.includes(entry.id)).sort((a, b) =>
        a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
      const byId = new Map(data.revisions.map(row => [row.id, row])), names = new Map(chosen.map(entry => [entry.id, entry.name]));
      const published = new Set(data.revisions.filter(row => row.publishedAt).map(row => row.cid));
      const unpublished = data.revisions.filter(row => names.has(row.entry) && !published.has(row.cid)).map(row => ({
        name: names.get(row.entry), entry: row.entry, revision: row.id, cid: row.cid, savedAt: row.savedAt,
      }));
      if (mode === 'references' && unpublished.length && !omitUnpublished)
        throw new LibraryError('unpublished', `${unpublished.length} revision${unpublished.length === 1 ? ' is' : 's are'} not published to 256t yet.`,
          { missing: unpublished });
      const kept = data.revisions.filter(row => names.has(row.entry) && (mode !== 'references' || published.has(row.cid)));
      const inline = new Set(mode === 'references' ? [] : kept.filter(row => mode === 'self-contained' || !published.has(row.cid)).map(row => row.cid));
      const absent = [...inline].filter(cid => !data.stored.has(cid));
      if (absent.length)
        throw new LibraryError('unavailable', 'Some revisions are only referenced. Fetch them before making this export.', { missing: absent });
      const exported = new Set(kept.map(row => row.id));
      const ancestor = row => {
        let parent = row.parent;
        while (parent !== null && !exported.has(parent)) parent = byId.get(parent)?.parent ?? null;
        return parent;
      };
      const entries = [], breakdown = [];
      for (const entry of chosen) {
        const rows = kept.filter(row => row.entry === entry.id).sort((a, b) => a.savedAt.localeCompare(b.savedAt) || a.id.localeCompare(b.id));
        if (!rows.length) continue;
        const head = exported.has(entry.head) ? entry.head : rows.at(-1).id;
        entries.push({
          name: entry.name, nameGenerated: entry.nameGenerated, description: entry.description, created: entry.created,
          updated: entry.updated, head,
          revisions: rows.map(row => ({ id: row.id, cid: row.cid, parent: ancestor(row), savedAt: row.savedAt })),
        });
        const sizes = new Map(rows.filter(row => inline.has(row.cid)).map(row => [row.cid, row.size ?? 0]));
        breakdown.push({ name: entry.name, bytes: [...sizes.values()].reduce((total, size) => total + size, 0) });
      }
      const blobs = {};
      if (inline.size) {
        const rows = await read(['blobs'], async ops => {
          const found = [];
          for (const cid of [...inline].sort()) found.push(await ops.get('blobs', cid));
          return found;
        });
        for (const row of rows) blobs[row.cid] = row.text;
      }
      const payload = JSON.stringify({
        format: CATALOG_FORMAT, version: 1, type: type.type, ...(app ? { app } : {}), exportedAt: clock(), mode, entries, blobs,
      });
      const size = bytes(payload).length;
      if (size > config.maxBytes)
        throw new LibraryError('too-large',
          `This export is ${size} bytes; the limit is ${config.maxBytes}. Try the compact or references-only form, or export fewer documents.`,
          { bytes: size, breakdown });
      return { payload, bytes: size, fileName: `${app ?? config.storagePrefix}-library.json`, contentType: 'application/json', mode, entries: entries.length,
        revisions: kept.length, inline: inline.size, omitted: mode === 'references' ? unpublished : [] };
    },
    async previewImport(input) {
      const catalog = parseCatalog(input, { type, maxBytes: config.maxBytes });
      for (const [cid, text] of catalog.blobs) {
        if (await computeCID(text) !== cid) throw new LibraryError('invalid', 'This library export is invalid: some contents do not match their CIDs.');
        try {
          documents.parse(text);
        } catch (error) { throw new LibraryError('invalid', `This library export contains a document this app cannot open: ${error.message}`); }
      }
      const local = await everything();
      const byName = new Map(local.entries.map(entry => [entry.nameKey, entry]));
      const entries = catalog.entries.map(entry => {
        const match = entry.name ? byName.get(nameKey(entry.name)) : undefined;
        const mine = match ? local.revisions.filter(row => row.entry === match.id) : [], cids = new Set(mine.map(row => row.cid));
        const added = entry.revisions.filter(row => !cids.has(row.cid)).length;
        const same = match && !added && catalog.revisions.get(entry.head).cid === mine.find(row => row.id === match.head)?.cid;
        return Object.freeze({
          index: entry.index, name: entry.name, description: entry.description, updated: entry.updated, revisions: entry.revisions.length,
          added,
          remote: entry.revisions.filter(row => !catalog.blobs.has(row.cid) && !local.stored.has(row.cid)).length,
          status: !match ? 'new' : same ? 'same' : 'conflict', local: match ? publicEntry(match) : null,
        });
      });
      const preview = Object.freeze({ app: catalog.app, mode: catalog.mode, exportedAt: catalog.exportedAt, entries: Object.freeze(entries) });
      previews.set(preview, catalog);
      return preview;
    },
    async commitImport(preview, decisions = {}) {
      const catalog = previews.get(preview);
      if (!catalog) throw new LibraryError('invalid', 'Preview the import again.');
      const plan = preview.entries.map(item => {
        const choice = decisions[item.index] ?? { new: 'import', same: 'skip' }[item.status];
        if (!choice) throw new LibraryError('decision', `Choose what to do with “${item.name}”.`, { index: item.index });
        if (!IMPORT_CHOICES[item.status].includes(choice))
          throw new LibraryError('invalid', `That choice is not available for “${item.name || 'Untitled'}”.`);
        return { item, entry: catalog.entries[item.index], choice };
      }).filter(step => step.choice !== 'skip');
      const result = await write(['entries', 'revisions', 'blobs'], async ops => {
        const at = clock(), ids = new Map(), stored = new Set(await ops.keys('blobs')), fresh = [];
        for (const step of plan) {
          const { entry, choice } = step;
          if (choice.startsWith('merge')) {
            [step.target] = await ops.index('entries', 'nameKey', nameKey(entry.name));
            if (!step.target) throw new LibraryError('changed', 'The library changed while you were reviewing. Preview the import again.');
            const mine = new Map((await ops.index('revisions', 'entry', step.target.id)).map(row => [row.cid, row.id]));
            for (const row of entry.revisions) {
              const known = mine.get(row.cid);
              ids.set(row.id, known ?? id());
              if (!known) {
                fresh.push([step, row]);
                mine.set(row.cid, ids.get(row.id));
              }
            }
            continue;
          }
          let name;
          if (choice === 'copy') name = await freeName(ops, `${[...entry.name].slice(0, LIBRARY_LIMITS.name - 12).join('')} (imported)`);
          else if (entry.name) {
            await claim(ops, entry.name);
            name = entry.name;
          } else {
            const head = catalog.revisions.get(entry.head), text = catalog.blobs.get(head.cid);
            name = await freeName(ops, text ? suggestName(documents.parse(text), describe) : 'Untitled');
          }
          step.target = {
            id: id(), name, nameKey: nameKey(name), nameGenerated: choice === 'import' && entry.nameGenerated,
            description: entry.description, created: entry.created, updated: entry.updated, head: null,
          };
          for (const row of entry.revisions) {
            ids.set(row.id, id());
            fresh.push([step, row]);
          }
        }
        let remote = 0;
        for (const [step, row] of fresh) {
          const text = catalog.blobs.get(row.cid);
          if (text !== undefined && !stored.has(row.cid)) {
            await ops.put('blobs', { cid: row.cid, text, size: bytes(text).length });
            stored.add(row.cid);
          }
          if (!stored.has(row.cid)) remote++;
          // Contents left out of an export were published, so they can be fetched from 256t.
          const known = text ?? (stored.has(row.cid) ? (await ops.get('blobs', row.cid))?.text : undefined);
          await ops.put('revisions', {
            id: ids.get(row.id), entry: step.target.id, cid: row.cid, parent: row.parent === null ? null : ids.get(row.parent) ?? null,
            savedAt: row.savedAt,
            kind: 'import', size: known === undefined ? cidLength(row.cid) : bytes(known).length,
            title: known === undefined ? null : suggestName(documents.parse(known), describe), ...(text === undefined ? { publishedAt: at } : {}),
          });
        }
        for (const { entry, choice, target } of plan) {
          if (choice === 'merge-local') continue;
          if (choice === 'merge-imported') Object.assign(target, {
            head: ids.get(entry.head), updated: at, description: entry.description || target.description,
          });
          else target.head = ids.get(entry.head);
          await ops.put('entries', target);
        }
        return { entries: plan.length, revisions: fresh.length, remote };
      });
      previews.delete(preview);
      return result;
    },
  };
}
