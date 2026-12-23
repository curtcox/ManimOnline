import { ServiceError } from '../connect/errors.js';
import { computeCID } from '../core/cid.js';
import { mergeDocuments } from '../core/merge.js';
import { KIB } from '../core/limits.js';

const KEY = 'named:documents';
const REMEMBERED = 10;
const REMEMBER_LIMIT = 256 * KIB; // characters of each copy kept for a later reload

/**
 * Documents kept under a name on HashBin (`/groceries`), saved and loaded by explicit action from any
 * device, and by other accounts the owner invited. Each save says which version it started from, and
 * HashBin refuses it if the name has moved since, so nothing unseen is ever overwritten.
 *
 * `services` is the kit's services client with `hashbin`; `store` a HashBinStore, used only to load
 * (and verify) versions by CID; `merge({base, mine, theirs, prefer})` returns `{doc, clean, conflicts}`
 * (and a `reason` when not clean), and may be the app's own, or async. `confirmUpTo` is the price (USD) of saving a new version that the person
 * agreed to in advance; anything dearer comes back as a `price` outcome to confirm.
 */
export function createNamedDocuments({ services, store, storage, merge = mergeDocuments, confirmUpTo = 0.01, months = 12, onChange = () => {} }) {
  const { documents } = store, hashbin = services?.hashbin;
  const text = doc => documents.serialize(doc);
  let current = null; // {name, cid, base (its text), role, shared}
  let latest = null; // the text last reported by the app
  const uploaded = new Set(); // versions already paid for, in case pointing the name at one failed

  const remembered = () => {
    try {
      const list = JSON.parse(storage.getItem(KEY) ?? '[]');
      return Array.isArray(list)
        ? list.filter(entry => typeof entry?.name === 'string' && typeof entry.base === 'string' && typeof entry.text === 'string')
        : [];
    } catch { return []; }
  };
  function remember() {
    if (!current) return;
    const others = remembered().filter(entry => entry.name !== current.name);
    const small = current.base.length <= REMEMBER_LIMIT && latest.length <= REMEMBER_LIMIT;
    // Losing this only means the next save compares against what is on HashBin, so a full store is not an error.
    try {
      storage.setItem(KEY, JSON.stringify([...(small ? [{ ...current, text: latest }] : []), ...others].slice(0, REMEMBERED)));
    } catch {}
  }
  function attach(alias, base) {
    current = { name: alias.name, cid: alias.cid, base, role: alias.role ?? 'owner', shared: alias.shared === true };
    latest = base;
    remember();
    onChange(view());
  }
  const view = () =>
    current ? Object.freeze({ name: current.name, cid: current.cid, role: current.role, shared: current.shared, changed: latest !== current.base }) : null;

  async function load(cid, signal) {
    signal?.throwIfAborted();
    try {
      return await store.load(cid);
    } catch (cause) { throw new ServiceError('unavailable',
      `The saved version could not be loaded: ${cause.message} It may have passed the time it was kept for.`, { service: 'hashbin', cause }); }
  }
  const missing = error => error instanceof ServiceError && error.detail === 'alias_not_found';

  /** Compare with the version now under the name. Nothing is saved: the app shows the result and asks. */
  async function reconcile(name, mine, alias, signal) {
    const theirs = await load(alias.cid, signal), known = current?.name === name ? current : null;
    const base = known ? documents.parse(known.base) : null;
    const attempt = prefer => merge({ base: base ?? { ...theirs, src: '' }, mine, theirs, prefer });
    // Without the version this document came from there is nothing to merge against: the person picks one.
    const result = base ? await attempt('mine') : { doc: mine, clean: false, conflicts: [] };
    const whole = !result.conflicts.length; // the clash is not in particular lines, so a side is kept as it is
    return Object.freeze({ status: 'changed', name, alias, by: alias.changedBy, at: alias.changedAt, base, mine, theirs,
      known: Boolean(base), clean: result.clean, merged: result.doc, conflicts: result.conflicts, reason: result.reason ?? null,
      /** The document for a choice: `mine`, `theirs`, or `both` to start editing by hand from. */
      settle: async prefer => whole && prefer !== 'both' ? (prefer === 'theirs' ? theirs : mine) : (await attempt(prefer)).doc });
  }

  return Object.freeze({
    /** USD: what a save may cost without asking each time. */
    confirmUpTo,
    get current() { return view(); },

    /** The names this account can open: its own, and those shared with it. */
    async list(options) {
      const { personal, joined } = await hashbin.aliases.list(options);
      return Object.freeze([
        ...personal.map(alias => Object.freeze({ name: alias.name, shared: false })),
        ...joined.map(name => Object.freeze({ name, shared: true })),
      ]);
    },

    async open(name, { signal } = {}) {
      const alias = await hashbin.aliases.get(name, { signal }), doc = await load(alias.cid, signal);
      return Object.freeze({ doc, alias, attach: () => attach(alias, text(doc)) });
    },

    /**
     * Save `doc` under `name`. Resolves with one `status`:
     * - `saved`, or `same` when the name already holds exactly this.
     * - `new`: the name does not exist yet; `cost` is for creating it. Call again with `create: true, confirmedCost`.
     * - `price`: this version costs more than `confirmUpTo`. Call again with `confirmedCost`.
     * - `changed`: the name holds a version this document did not start from. Nothing was saved. `merged`, `clean`,
     *   `conflicts`, `theirs`, `by` and `at` describe it; `adopt(result, doc)` then `save` settles it.
     */
    async save(name, doc, { create = false, confirmedCost, signal } = {}) {
      const payload = text(doc), cid = await computeCID(payload), options = { contentType: 'application/json' };
      let alias = null;
      try {
        alias = await hashbin.aliases.get(name, { signal });
      } catch (error) { if (!missing(error)) throw error; }
      if (alias?.cid === cid) {
        attach(alias, payload);
        return Object.freeze({ status: 'same', name, alias });
      }
      const known = current?.name === name ? current : null;
      if (alias && alias.cid !== known?.cid) return reconcile(name, doc, alias, signal);
      const version = uploaded.has(cid) ? null : await hashbin.quote('hashbin.publish', payload, options);
      const naming = alias ? null : await hashbin.quote('hashbin.aliases.create', name, cid, { months });
      const cost = Math.round(((version?.cost ?? 0) + (naming?.cost ?? 0)) * 1e6) / 1e6;
      const agreed = confirmedCost ?? (alias ? confirmUpTo : -1);
      if (!alias && !create) return Object.freeze({ status: 'new', name, cost, months });
      if (cost > agreed + 1e-9) return Object.freeze({ status: alias ? 'price' : 'new', name, cost, months });
      signal?.throwIfAborted();
      // From here the save runs to its end: stopping between paying and naming would lose the version.
      if (version) {
        const published = await hashbin.publish(payload, { ...options, confirmedCost: version.cost });
        if (published.pending) throw new ServiceError('gate_pending', 'Approve this save on your other device, then save again.', { service: 'hashbin' });
        uploaded.add(cid);
      }
      if (!alias) {
        const created = await hashbin.aliases.create(name, cid, { months, confirmedCost: naming.cost });
        if (created?.pending) throw new ServiceError('gate_pending', 'Approve this save on your other device, then save again.', { service: 'hashbin' });
        attach({ name, cid }, payload);
        return Object.freeze({ status: 'saved', name, created: true, cost });
      }
      try {
        await hashbin.aliases.point(name, cid, { expected: alias.cid });
      } catch (error) {
        // Someone saved between the look and the save. HashBin kept theirs.
        if (error instanceof ServiceError && error.detail === 'alias_changed') return reconcile(name, doc, await hashbin.aliases.get(name));
        throw error;
      }
      attach({ ...alias, cid }, payload);
      return Object.freeze({ status: 'saved', name, created: false, cost });
    },

    /** Take `doc` as made from the version a `changed` outcome found, so that the next save replaces that one. */
    adopt({ alias, theirs }, doc) {
      attach(alias, text(theirs));
      latest = text(doc);
      remember();
      onChange(view());
    },

    /** The document was edited. */
    changed(doc) {
      if (!current) return;
      const before = latest !== current.base;
      latest = text(doc);
      remember();
      if (before !== (latest !== current.base)) onChange(view());
    },

    /**
     * Another document is on screen. If it is exactly what this device last had under a name (a reload, or a restored
     * draft), the name and the version it came from are taken up again; anything else belongs to no name.
     */
    opened(doc) {
      const now = text(doc), found = remembered().find(entry => entry.text === now);
      current = found
        ? { name: found.name, cid: found.cid, base: found.base, role: found.role === 'member' ? 'member' : 'owner', shared: found.shared === true }
        : null;
      latest = found ? now : null;
      onChange(view());
    },

    get: (name, options) => hashbin.aliases.get(name, options),
    /** An earlier version from a name's history. */
    version: (cid, { signal } = {}) => load(cid, signal),
    invite: (name, options) => hashbin.aliases.invite(name, options),
    join: (invite, code, label, options) => hashbin.aliases.join(invite, code, label, options),
    removeMember: (name, id, options) => hashbin.aliases.removeMember(name, id, options),
    async remove(name, options) {
      const result = await hashbin.aliases.remove(name, options);
      try {
        storage.setItem(KEY, JSON.stringify(remembered().filter(entry => entry.name !== name)));
      } catch {}
      if (current?.name === name) {
        current = null;
        latest = null;
        onChange(null);
      }
      return result;
    },
  });
}
