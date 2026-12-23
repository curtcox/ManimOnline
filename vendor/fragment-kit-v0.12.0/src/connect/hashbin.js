import { ServiceError } from './errors.js';
import { createServiceCalls, invalidInput } from './service.js';
import { costOf } from './transport.js';
import { ALIAS_NAME, computeCID, isCID } from '../core/cid.js';
import { INVITATION } from '../core/named-link.js';
import { bytes as utf8 } from '../core/bytes.js';
import { CONTENT_TYPE, isInteger, isPlainObject, removeHidden } from '../core/validate.js';
import { FRAME_LIMITS } from './dba.js';

const SERVICE = 'hashbin';
/** The frame carries at most 1 MiB per request; larger documents use the HashBin SDK popup (HashBinStore). */
export const UPLOAD_LIMIT = FRAME_LIMITS.body;
const MEMBER = /^mem_[0-9a-f]{16}$/;
const bad = invalidInput(SERVICE);
const cents = value => Number.isSafeInteger(value) && value >= 0 ? value / 100 : null;
const shortTime = value => typeof value === 'string' && value.length <= 40 ? value : null;

/**
 * HashBin through devicebasedauth.org: raw uploads (`POST /api/content`) and personal aliases.
 * HashBin has no HTTP dry run (a `dry_run` query would really upload), so the price comes from its public calculator
 * and every upload carries the confirmed price as `max_cost_cents`, a ceiling HashBin enforces before charging.
 * HashBin also refuses `Idempotency-Key` and `X-Dry-Run` in its CORS preflight; neither is ever sent.
 */
export function createHashbin({ transport, paid, config }) {
  const { can, call } = createServiceCalls({ service: SERVICE, config, transport, paid });
  function content(value, { contentType = 'application/octet-stream', retentionMonths = config.retentionMonths } = {}) {
    const data = typeof value === 'string' ? utf8(value) : value instanceof Uint8Array ? value : bad('content');
    if (!data.length || data.length > UPLOAD_LIMIT)
      throw new ServiceError('too_large',
        `HashBin uploads through ${transport.hosts?.dba ?? 'devicebasedauth.org'} are limited to 1 MiB. Use Save to HashBin for larger documents.`,
        { service: SERVICE });
    if (typeof contentType !== 'string' || !CONTENT_TYPE.test(contentType)) bad('content type');
    if (!isInteger(retentionMonths, 1, 120)) bad('retention');
    return { data, contentType, retentionMonths };
  }
  const aliasName = name => {
    if (typeof name !== 'string' || !ALIAS_NAME.test(name) || name.includes('..') || isCID(name)) bad('alias name');
    return name;
  };
  const aliasCid = value => {
    if (!isCID(value)) bad('CID');
    return value;
  };
  const months = value => {
    if (!isInteger(value, 1, 120)) bad('alias term');
    return value;
  };
  function aliasView(value) {
    if (!isPlainObject(value) || typeof value.name !== 'string' || !ALIAS_NAME.test(value.name) || !isCID(value.cid)) return null;
    return Object.freeze({ name: value.name, cid: value.cid, paidThrough: shortTime(value.paid_through), autoRenew: value.auto_renew === true });
  }
  const invalid = what => new ServiceError('invalid_response', `HashBin sent an invalid ${what}.`, { service: SERVICE });
  /** Who changed a name: `label` is what a member called themselves, null for the owner. Untrusted text. */
  const person = value => Object.freeze({ you: value?.you === true, label: typeof value?.label === 'string' ? removeHidden(value.label).slice(0, 80) : null });
  const list = value => Array.isArray(value) ? value.slice(0, 100) : [];
  /** A name as HashBin's shared-alias routes answer it: where it points now, who moved it, and who shares it. */
  function currentView(value) {
    const alias = aliasView(value);
    if (!alias) throw invalid('alias');
    return Object.freeze({
      ...alias, role: value.role === 'member' ? 'member' : 'owner', shared: value.shared === true, changedAt: shortTime(value.changed_at),
      changedBy: person(value.changed_by),
      history: Object.freeze(list(value.history).filter(entry => isCID(entry?.cid)).map(entry =>
        Object.freeze({ cid: entry.cid, at: shortTime(entry.at), by: person(entry.by) }))),
      members: Object.freeze(list(value.members).filter(entry => MEMBER.test(entry?.id)).map(entry =>
        Object.freeze({ id: entry.id, label: person(entry).label ?? '', joinedAt: shortTime(entry.joined_at) }))),
      openInvites: Number.isSafeInteger(value.open_invites) ? value.open_invites : 0,
    });
  }
  const personal = (name, rest = '') => `/api/user/aliases/personal/${encodeURIComponent(aliasName(name))}${rest}`;
  /** Price for `size` bytes kept `retentionMonths`: HashBin's public calculator; content of 64 bytes or less is inline and free. */
  async function price(size, retentionMonths, signal) {
    if (size <= 64) return 0;
    const json = await call({ method: 'POST', path: '/api/payments/calculate', body: { size_bytes: size, retention_months: retentionMonths }, signal });
    const value = cents(json.cost_cents);
    if (value === null) throw new ServiceError('invalid_response', 'HashBin sent an invalid price.', { service: SERVICE });
    return value;
  }
  async function listAliases(signal) {
    can('aliases:read');
    const json = await call({ path: '/api/user/aliases', signal });
    if (!Array.isArray(json.personal) || json.personal.length > 1000)
      throw new ServiceError('invalid_response', 'HashBin sent an invalid alias list.', { service: SERVICE });
    return Object.freeze({ personal: Object.freeze(json.personal.map(aliasView).filter(Boolean)),
      joined: Object.freeze(list(json.joined).map(entry => entry?.name).filter(name => typeof name === 'string' && ALIAS_NAME.test(name))),
      changesLeft: Number.isSafeInteger(json.changes_left) ? json.changes_left : null,
      monthlyPrice: cents(json.monthly_price_cents), maxMonths: Number.isSafeInteger(json.max_months) ? json.max_months : 120 });
  }
  return Object.freeze({
    limit: UPLOAD_LIMIT,
    async quote(operation, ...args) {
      if (operation === 'hashbin.publish') {
        can('content:write');
        const { data, contentType, retentionMonths } = content(args[0], args[1]);
        const cid = await computeCID(data);
        return paid.remember(operation, [cid, contentType, retentionMonths], await price(data.length, retentionMonths), { cid });
      }
      if (operation === 'hashbin.aliases.create') {
        can('aliases:purchase');
        const [name, cid, options = {}] = args, term = months(options.months ?? 12);
        aliasName(name);
        aliasCid(cid);
        const { monthlyPrice } = await listAliases();
        if (monthlyPrice === null) throw new ServiceError('invalid_response', 'HashBin sent an invalid alias price.', { service: SERVICE });
        return paid.remember(operation, [name, cid, term], Math.round(monthlyPrice * term * 100) / 100);
      }
      throw new ServiceError('invalid', 'Unknown HashBin operation.', { service: SERVICE });
    },
    /**
     * Uploads `value` (bytes or text) after a quote. Resolves with the verified CID: HashBin's answer must match the
     * CID computed here from the same bytes. Uploading bytes HashBin already holds extends them, and is charged again.
     */
    publish: paid.gated(async (value, { confirmedCost, signal, pending, ...options } = {}) => {
      can('content:write');
      const { data, contentType, retentionMonths } = content(value, options);
      // Hashing is local; the reservation still precedes every request.
      const cid = await computeCID(data);
      const reservation = paid.reserve('hashbin.publish', [cid, contentType, retentionMonths], confirmedCost, { pending });
      // HashBin refuses (409 max_cost_exceeded) before charging more than the confirmed price.
      const query = { retention_months: retentionMonths, max_cost_cents: Math.ceil(reservation.confirmed * 100 - 1e-9) };
      const result = await paid.attempt(reservation, () =>
        transport.send({ service: SERVICE, method: 'POST', path: '/api/content', query, raw: data, contentType, signal, paid: reservation }));
      const json = result.json ?? {};
      reservation.settle(costOf(result.headers, json) ?? cents(json.cost_cents) ?? reservation.confirmed);
      if (json.cid !== cid) throw new ServiceError('invalid_response', 'HashBin content does not match its CID.', { service: SERVICE });
      return Object.freeze({ cid, size: data.length, expiresAt: shortTime(json.expires_at), cost: cents(json.cost_cents), extended: result.status === 200 });
    }),
    aliases: Object.freeze({
      /** This account's personal aliases, its remaining daily changes and the monthly price. */
      list: ({ signal } = {}) => listAliases(signal),
      /** The CID a name resolves to for this account: its personal alias first, then the global name. */
      async resolve(name, { signal } = {}) {
        can('aliases:read');
        const json = await call({ path: `/api/aliases/${encodeURIComponent(aliasName(name))}/resolve`, signal });
        if (!isCID(json.cid)) throw new ServiceError('invalid_response', 'HashBin sent an invalid alias.', { service: SERVICE });
        return Object.freeze({ cid: json.cid, source: json.source === 'personal' ? 'personal' : 'global' });
      },
      /** Buys a personal alias for `months` (default 12) after a quote. The request id makes a retry safe. */
      create: paid.gated(async (name, cid, { months: term = 12, confirmedCost, signal, pending } = {}) => {
        can('aliases:purchase');
        aliasName(name);
        aliasCid(cid);
        months(term);
        const reservation = paid.reserve('hashbin.aliases.create', [name, cid, term], confirmedCost, { pending });
        // The request id is the reservation's key, so a resumed purchase is the same request.
        const json = await paid.attempt(reservation, () => call({
          method: 'POST', path: '/api/user/aliases/personal', body: { name, cid, months: term, request_id: reservation.key }, signal,
          paid: reservation,
        }));
        reservation.settle(cents(json.charged_cents) ?? reservation.confirmed);
        return aliasView(json.alias);
      }),
      /**
       * Points a personal or joined alias at another CID. Free, but counts toward the owner's changes a day. With
       * `expected`, HashBin refuses when the name no longer points there: the error's `detail` is `alias_changed` and
       * its `current` is `{cid, changedAt, changedBy}`, the version that would have been overwritten unseen.
       */
      async point(name, cid, { expected, signal } = {}) {
        can('aliases:write');
        try {
          const json = await call({
            method: 'PUT', path: personal(name),
            body: { cid: aliasCid(cid), ...(expected === undefined ? {} : { expected_cid: aliasCid(expected) }) }, signal,
          });
          return aliasView(json.alias) ?? (() => {
            throw invalid('alias');
          })();
        } catch (error) {
          if (error instanceof ServiceError && error.detail === 'alias_changed') {
            if (!isCID(error.current?.cid)) throw invalid('alias');
            error.current = Object.freeze({
              cid: error.current.cid, changedAt: shortTime(error.current.changed_at), changedBy: person(error.current.changed_by),
            });
          }
          throw error;
        }
      },
      /** Where a personal or joined name points right now, with its earlier versions and the people on it. */
      async get(name, { signal } = {}) {
        can('aliases:read');
        return currentView((await call({ path: personal(name), signal })).alias);
      },
      /** Invites one account to a name: `{invite, code, expiresAt}`. `invite` may go in a link; `code` is a secret and never may. */
      async invite(name, { signal } = {}) {
        can('aliases:share');
        const json = await call({ method: 'POST', path: personal(name, '/invites'), signal });
        if (!INVITATION.test(json.invite) || !/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(json.code)) throw invalid('invitation');
        return Object.freeze({ invite: json.invite, code: json.code, expiresAt: shortTime(json.expires_at) });
      },
      /** Joins a name another account shared. `label` is what its people see beside your changes; `name` is what you call it. */
      async join(invite, code, label, { name, signal } = {}) {
        can('aliases:share');
        if (!INVITATION.test(invite)) bad('invitation');
        if (typeof code !== 'string' || !code.trim() || code.length > 40) bad('code');
        if (typeof label !== 'string' || !label.trim() || label.length > 80) bad('name for others to see');
        return currentView((await call({
          method: 'POST', path: '/api/user/aliases/joined',
          body: { invite, code: code.trim(), label: label.trim(), ...(name === undefined ? {} : { name: aliasName(name) }) }, signal,
        })).alias);
      },
      /** The owner takes an account off a name. */
      async removeMember(name, id, { signal } = {}) {
        can('aliases:share');
        if (!MEMBER.test(id)) bad('member');
        return currentView((await call({ method: 'DELETE', path: personal(name, `/members/${id}`), signal })).alias);
      },
      /** Leaves a joined name, or deletes a personal one without a refund. */
      async remove(name, { signal } = {}) {
        can('aliases:write');
        const json = await call({ method: 'DELETE', path: personal(name), signal });
        return Object.freeze({ left: json.left === true });
      },
    }),
  });
}
