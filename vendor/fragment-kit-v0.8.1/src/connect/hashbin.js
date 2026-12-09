import { ServiceError } from './errors.js';
import { costOf } from './transport.js';
import { computeCID, isCID } from '../core/cid.js';
import { bytes as utf8 } from '../core/bytes.js';

const SERVICE = 'hashbin';
/** The frame carries at most 1 MiB per request; larger documents use the HashBin SDK popup (HashBinStore). */
export const UPLOAD_LIMIT = 1024 * 1024;
export const ALIAS_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/;
const CONTENT_TYPE = /^[\x21-\x7e][\x20-\x7e]{0,254}$/;
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const bad = what => { throw new ServiceError('invalid', `Invalid ${what}.`, { service: SERVICE }); };
const cents = value => Number.isSafeInteger(value) && value >= 0 ? value / 100 : null;
const time = value => typeof value === 'string' && value.length <= 40 ? value : null;

/**
 * HashBin through devicebasedauth.org: raw uploads (`POST /api/content`) and personal aliases.
 * HashBin has no HTTP dry run (a `dry_run` query would really upload), so the price comes from its public calculator
 * and every upload carries the confirmed price as `max_cost_cents`, a ceiling HashBin enforces before charging.
 * HashBin also refuses `Idempotency-Key` and `X-Dry-Run` in its CORS preflight; neither is ever sent.
 */
export function createHashbin({ transport, paid, config }) {
  const can = action => { if (!config.actions.includes(action)) throw new ServiceError('forbidden_action', `This app did not ask for HashBin ${action} access.`, { service: SERVICE }); };
  async function call(request) {
    try { const result = await transport.send({ service: SERVICE, ...request }); paid.record(costOf(result.headers, result.json)); return result.json ?? {}; }
    catch (error) { if (error instanceof ServiceError && error.cost) paid.record(error.cost); throw error; }
  }
  function content(value, { contentType = 'application/octet-stream', retentionMonths = config.retentionMonths } = {}) {
    const data = typeof value === 'string' ? utf8(value) : value instanceof Uint8Array ? value : bad('content');
    if (!data.length || data.length > UPLOAD_LIMIT) throw new ServiceError('too_large', 'HashBin uploads through devicebasedauth.org are limited to 1 MiB. Use Save to HashBin for larger documents.', { service: SERVICE });
    if (typeof contentType !== 'string' || !CONTENT_TYPE.test(contentType)) bad('content type');
    if (!Number.isSafeInteger(retentionMonths) || retentionMonths < 1 || retentionMonths > 120) bad('retention');
    return { data, contentType, retentionMonths };
  }
  const aliasName = name => { if (typeof name !== 'string' || !ALIAS_NAME.test(name) || name.includes('..') || isCID(name)) bad('alias name'); return name; };
  const aliasCid = value => { if (!isCID(value)) bad('CID'); return value; };
  const months = value => { if (!Number.isSafeInteger(value) || value < 1 || value > 120) bad('alias term'); return value; };
  function aliasView(value) {
    if (!plain(value) || typeof value.name !== 'string' || !ALIAS_NAME.test(value.name) || !isCID(value.cid)) return null;
    return Object.freeze({ name: value.name, cid: value.cid, paidThrough: time(value.paid_through), autoRenew: value.auto_renew === true });
  }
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
    if (!Array.isArray(json.personal) || json.personal.length > 1000) throw new ServiceError('invalid_response', 'HashBin sent an invalid alias list.', { service: SERVICE });
    return Object.freeze({ personal: Object.freeze(json.personal.map(aliasView).filter(Boolean)), changesLeft: Number.isSafeInteger(json.changes_left) ? json.changes_left : null,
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
        aliasName(name); aliasCid(cid);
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
      let result;
      try { result = await transport.send({ service: SERVICE, method: 'POST', path: '/api/content', query, raw: data, contentType, signal, paid: reservation }); }
      catch (error) { if (error instanceof ServiceError && error.cost !== undefined) reservation.settle(error.cost); throw error; }
      const json = result.json ?? {};
      reservation.settle(costOf(result.headers, json) ?? cents(json.cost_cents) ?? reservation.confirmed);
      if (json.cid !== cid) throw new ServiceError('invalid_response', 'HashBin content does not match its CID.', { service: SERVICE });
      return Object.freeze({ cid, size: data.length, expiresAt: time(json.expires_at), cost: cents(json.cost_cents), extended: result.status === 200 });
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
        aliasName(name); aliasCid(cid); months(term);
        const reservation = paid.reserve('hashbin.aliases.create', [name, cid, term], confirmedCost, { pending });
        let json;
        // The request id is the reservation's key, so a resumed purchase is the same request.
        try { json = await call({ method: 'POST', path: '/api/user/aliases/personal', body: { name, cid, months: term, request_id: reservation.key }, signal, paid: reservation }); }
        catch (error) { if (error instanceof ServiceError && error.cost !== undefined) reservation.settle(error.cost); throw error; }
        reservation.settle(cents(json.charged_cents) ?? reservation.confirmed);
        return aliasView(json.alias);
      }),
      /** Points a personal alias at another CID. Free, but counts toward HashBin's 100 changes a day. */
      async point(name, cid, { signal } = {}) {
        can('aliases:write');
        const json = await call({ method: 'PUT', path: `/api/user/aliases/personal/${encodeURIComponent(aliasName(name))}`, body: { cid: aliasCid(cid) }, signal });
        return aliasView(json.alias);
      },
    }),
  });
}
