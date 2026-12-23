import { bounded, text as decodeText } from '../core/bytes.js';
import { isCID } from '../core/cid.js';
import { LibraryError } from './backends.js';
import { cleanName, cleanDescription, nameKey } from './names.js';
import { ID, SLUG, checkFields, checkShape, isPlainObject, isoTime } from '../core/validate.js';
import { FORMATS } from '../core/formats.js';

export const CATALOG_FORMAT = FORMATS.library;
export const CATALOG_MODES = Object.freeze(['self-contained', 'compact', 'references']);
export const CATALOG_LIMITS = Object.freeze({ entries: 1000, revisions: 10000 });
const invalid = message => new LibraryError('invalid', `This library export is invalid: ${message}`);
const refuse = detail => {
  throw invalid(`${detail}.`);
};
const id = { required: true, test: value => typeof value === 'string' && ID.test(value), says: 'is malformed' };
const date = { required: true, test: value => isoTime(value) !== null, says: 'is an invalid date' };
const EXPORT = {
  format: {}, version: {}, type: { required: true },
  app: { test: value => typeof value === 'string' && SLUG.test(value), says: 'is malformed' },
  exportedAt: date,
  mode: { required: true, test: value => CATALOG_MODES.includes(value), says: 'is unknown' },
  entries: {
    required: true, test: value => Array.isArray(value) && value.length <= CATALOG_LIMITS.entries,
    says: `must list at most ${CATALOG_LIMITS.entries} documents`,
  },
  blobs: { required: true, test: isPlainObject, says: 'must be an object' },
};
const ENTRY = {
  name: { required: true }, description: {}, created: date, updated: date, head: { required: true },
  nameGenerated: { test: value => typeof value === 'boolean', says: 'must be true or false' },
  revisions: { required: true, test: value => Array.isArray(value) && value.length > 0, says: 'must list at least one revision' },
};
const REVISION = {
  id, cid: { required: true, test: isCID, says: 'is an invalid CID' }, parent: { ...id, test: value => value === null || id.test(value) },
  savedAt: date,
};
function cleaned(clean, value, where) {
  try {
    return clean(value);
  } catch (error) { throw invalid(`${where}: ${error.message}`); }
}

/** Strictly validates catalog structure. Blob CIDs and documents are verified separately (asynchronously). */
export function parseCatalog(input, { type, maxBytes }) {
  const payload = typeof input === 'string' ? input : decodeText(bounded(input, maxBytes));
  try {
    bounded(payload, maxBytes);
  } catch { throw new LibraryError('too-large', `Library exports can be at most ${maxBytes} bytes.`); }
  let value;
  try {
    value = JSON.parse(payload);
  } catch { throw invalid('it is not JSON.'); }
  if (value?.format !== CATALOG_FORMAT) throw new LibraryError('invalid', 'This is not a Fragment Kit library export.');
  if (value.version !== 1) throw new LibraryError('invalid', 'This library export uses an unsupported version.');
  checkFields(value, { allowed: Object.keys(EXPORT) }, 'The export', refuse);
  if (value.type !== type.type)
    throw new LibraryError('wrong-type',
      `This library export is for ${typeof value.type === 'string' ? value.type.slice(0, 40) : 'another app'}, not ${type.type}.`);
  checkShape(value, EXPORT, 'The export', refuse);
  const revisions = new Map(), blobs = new Map(), names = new Set();
  for (const [cid, text] of Object.entries(value.blobs)) {
    if (!isCID(cid) || typeof text !== 'string') throw invalid('contents are malformed.');
    blobs.set(cid, text);
  }
  const entries = value.entries.map((entry, index) => {
    const where = `Document ${index + 1}`;
    checkShape(entry, ENTRY, where, refuse);
    const rows = entry.revisions.map(revision => {
      checkShape(revision, REVISION, `${where} revision`, refuse);
      if (revisions.has(revision.id)) throw invalid(`${where} has a repeated revision id.`);
      const row = { id: revision.id, cid: revision.cid, parent: revision.parent, savedAt: isoTime(revision.savedAt), entry: index };
      revisions.set(row.id, row);
      return row;
    });
    if (revisions.size > CATALOG_LIMITS.revisions) throw invalid(`it must contain at most ${CATALOG_LIMITS.revisions} revisions.`);
    if (!rows.some(row => row.id === entry.head)) throw invalid(`${where} has an unknown current revision.`);
    const name = cleaned(cleanName, entry.name, where);
    if (name && names.has(nameKey(name))) throw invalid(`${where} repeats another document's name.`);
    names.add(nameKey(name));
    return { index, name, nameGenerated: entry.nameGenerated ?? !name, description: cleaned(cleanDescription, entry.description ?? '', where),
      created: isoTime(entry.created), updated: isoTime(entry.updated), head: entry.head, revisions: rows };
  });
  const checked = new Set();
  for (const row of revisions.values()) {
    const path = new Set();
    for (let id = row.id; id !== null && !checked.has(id); id = revisions.get(id).parent) {
      if (!revisions.has(id)) throw invalid('a revision names an unknown parent.');
      if (path.has(id)) throw invalid('revision parents form a cycle.');
      path.add(id);
    }
    for (const id of path) checked.add(id);
  }
  const referenced = new Set([...revisions.values()].map(row => row.cid));
  for (const cid of blobs.keys()) if (!referenced.has(cid)) throw invalid('it contains unreferenced contents.');
  if (value.mode === 'self-contained' && [...referenced].some(cid => !blobs.has(cid))) throw invalid('a self-contained export is missing contents.');
  if (value.mode === 'references' && blobs.size) throw invalid('a references-only export cannot contain contents.');
  return { type: value.type, app: value.app ?? null, exportedAt: isoTime(value.exportedAt), mode: value.mode, entries, revisions, blobs };
}
