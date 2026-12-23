import { json, authorize, allows } from './common.js';
import { computeCID } from '../../../src/core/cid.js';

const NAME = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/;
const REQUEST_ID = /^[A-Za-z0-9:_-]{1,100}$/;
/**
 * Fake hashbin.org: raw upload with `max_cost_cents` (201 new, 200 extension), the public price calculator,
 * personal aliases and the DBA account summary. Cents, as HashBin sends them; uploads send no money headers.
 * HashBin grants carry no resources. Accounts that share names take the same `world`; a personal alias and
 * the joined names on it are one record there. Test fixture only.
 */
export const createFakeWorld = () => ({ content: new Map(), invites: new Map(), sequence: 0 });
export function createFakeHashbin({ centsPerMonth = 2, balanceCents = 500, aliasMonthCents = 1, world = createFakeWorld() } = {}) {
  const { content } = world, aliases = new Map(), joined = new Map(), purchases = new Map(), me = Symbol('account');
  const state = { world, content, aliases, joined, requests: [], balanceCents, changesLeft: 100, linked: true, corruptCid: false };
  const price = (size, months) => size <= 64 ? 0 : centsPerMonth * months * Math.max(1, Math.ceil(size / (1024 * 1024)));
  const error = (status, code, extra = {}) => json({ error: code, message: code.replace(/_/g, ' '), ...extra }, status);
  const alias = name => { const { cid, paid_through, auto_renew, created_at, renewal_months } = aliases.get(name); return { name, cid, paid_through, auto_renew, created_at, renewal_months }; };
  const record = name => aliases.get(name) ?? joined.get(name);
  const who = by => ({ you: by === me, label: by === me ? null : by?.label ?? null });
  const actor = item => item.owner === me ? me : item.members.find(member => member.account === me);
  // A change is kept with who made it; a member is known by what they called themselves, the owner by nothing.
  const changedBy = (item, entry) => entry.by === me || entry.by?.account === me ? { you: true, label: null } : who(entry.by);
  const view = (name, item) => ({ name, role: item.owner === me ? 'owner' : 'member', shared: item.members.length > 0, cid: item.cid, paid_through: item.paid_through, created_at: item.created_at,
    changed_at: item.log.at(-1).at, changed_by: changedBy(item, item.log.at(-1)), history: item.log.slice(0, -1).reverse().map(entry => ({ cid: entry.cid, at: entry.at, by: changedBy(item, entry) })),
    ...(item.owner === me ? { auto_renew: false, members: item.members.map(({ id, label }) => ({ id, label, joined_at: '2026-12-07T00:00:00.000Z' })), open_invites: [...world.invites.values()].filter(invite => invite.item === item).length } : {}) });
  /** Moves a name as another device or account would, outside this client. `by` is null for the same account. */
  state.move = (name, cid, by = null) => { const item = record(name); item.cid = cid; item.log.push({ cid, at: '2026-12-08T00:00:00.000Z', by: by === null ? me : { label: by } }); };
  const stamp = () => new Date(Date.UTC(2026, 11, 7) + ++world.sequence * 1000).toISOString();
  async function handle(request, auth) {
    const url = new URL(request.url);
    state.requests.push({ method: request.method, path: url.pathname + url.search, contentType: request.headers.get('content-type'), idempotency: request.headers.get('idempotency-key') });
    if (url.pathname === '/api/payments/calculate' && request.method === 'POST') {
      const body = await request.json();
      if (!Number.isSafeInteger(body.size_bytes) || body.size_bytes < 1 || !Number.isSafeInteger(body.retention_months) || body.retention_months < 1 || body.retention_months > 120) return error(400, 'invalid_request');
      const cost = price(body.size_bytes, body.retention_months);
      return json({ size_bytes: body.size_bytes, retention_months: body.retention_months, cost_cents: cost, cost_formatted: `$${(cost / 100).toFixed(2)}` });
    }
    const access = authorize(request, auth); if (access.error) return access.error;
    if (!state.linked) return error(403, 'account_not_linked');
    const grant = access.grant('hashbin.org');
    if (grant?.resources) return error(403, 'forbidden');
    const need = action => allows(grant, `hashbin:${action}`);
    if (url.pathname === '/api/content' && request.method === 'POST') {
      if (!need('content:write')) return error(403, 'forbidden');
      const data = new Uint8Array(await request.arrayBuffer());
      const months = Number(url.searchParams.get('retention_months') ?? 1), max = url.searchParams.get('max_cost_cents');
      if (url.searchParams.has('dry_run')) return error(400, 'unexpected_dry_run');
      const cid = await computeCID(data), cost = price(data.length, months);
      if (max !== null && cost > Number(max)) return error(409, 'max_cost_exceeded', { cost_cents: cost, max_cost_cents: Number(max) });
      if (state.balanceCents < cost) return error(402, 'insufficient_balance', { required_cents: cost, links: { deposit: 'https://hashbin.org/deposit.html' } });
      state.balanceCents -= cost;
      const existing = content.has(cid);
      content.set(cid, { data, type: request.headers.get('content-type'), months: (content.get(cid)?.months ?? 0) + months });
      return json({ cid: state.corruptCid ? 'A'.repeat(cid.length) : cid, size_bytes: data.length, expires_at: '2027-01-06T00:00:00.000Z', cost_cents: cost, new_balance_cents: state.balanceCents, url: `https://hashbin.org/content/${cid}` }, existing ? 200 : 201);
    }
    if (url.pathname === '/api/dba/summary' && request.method === 'GET') {
      if (!need('account:read')) return error(403, 'forbidden');
      const micros = state.balanceCents * 10000;
      return json({ credential_spend_version: 1, site: 'hashbin.org', account: 'acct_fake', status: 'active', refundable: false, balance_microdollars: micros, held_microdollars: 0, spent_today_microdollars: 0, spent_month_microdollars: 0, caps: { daily_microdollars: null, monthly_microdollars: null }, as_of: '2026-12-06T00:00:00.000Z', cost_microdollars: 10000 }, 200, { 'x-cost-microdollars': '10000', 'x-balance-microdollars': String(micros) });
    }
    if (url.pathname === '/api/user/aliases' && request.method === 'GET') {
      if (!need('aliases:read')) return error(403, 'forbidden');
      return json({ personal: [...aliases.keys()].map(alias), joined: [...joined].map(([name, item]) => ({ name, label: actor(item)?.label ?? '', joined_at: '2026-12-07T00:00:00.000Z' })), global: [], offers: [], changes_left: state.changesLeft, monthly_price_cents: aliasMonthCents, max_months: 120, max_aliases: 100 });
    }
    const resolve = url.pathname.match(/^\/api\/aliases\/([^/]+)\/resolve$/);
    if (resolve && request.method === 'GET') {
      const name = decodeURIComponent(resolve[1]);
      return aliases.has(name) ? json({ cid: aliases.get(name).cid, source: 'personal' }) : error(404, 'not_found');
    }
    if (url.pathname === '/api/user/aliases/personal' && request.method === 'POST') {
      if (!need('aliases:purchase')) return error(403, 'forbidden');
      const body = await request.json(), months = body.months ?? 12;
      if (!NAME.test(body.name ?? '') || !REQUEST_ID.test(body.request_id ?? '') || !Number.isSafeInteger(months) || months < 1 || months > 120) return error(400, 'invalid_request');
      if (purchases.has(body.request_id)) return json(purchases.get(body.request_id));
      if (record(body.name)) return error(409, 'name_taken');
      const cost = months * aliasMonthCents;
      if (state.balanceCents < cost) return error(400, 'insufficient_balance', { required_cents: cost });
      state.balanceCents -= cost;
      aliases.set(body.name, { cid: body.cid, paid_through: '2027-12-06T00:00:00.000Z', auto_renew: false, created_at: '2026-12-06T00:00:00.000Z', renewal_months: months, owner: me, members: [], log: [{ cid: body.cid, at: stamp(), by: me }] });
      const reply = { alias: alias(body.name), charged_cents: cost };
      purchases.set(body.request_id, reply);
      return json(reply, 201);
    }
    if (url.pathname === '/api/user/aliases/joined' && request.method === 'POST') {
      if (!need('aliases:share')) return error(403, 'forbidden');
      const body = await request.json(), invite = world.invites.get(body.invite);
      if (!invite) return error(404, 'invite_not_found');
      if (body.code.toUpperCase().replace(/[^0-9A-Z]/g, '') !== invite.code.replace('-', '')) { if (--invite.tries === 0) world.invites.delete(body.invite); return error(403, 'wrong_code', { tries_left: invite.tries }); }
      const name = body.name ?? invite.name;
      if (invite.item.owner === me) return error(409, 'own_alias');
      if ([...joined.values()].includes(invite.item)) return error(409, 'already_joined');
      if (record(name)) return error(409, 'name_taken');
      if (!body.label?.trim() || body.label.length > 40) return error(400, 'invalid_label');
      world.invites.delete(body.invite);
      invite.item.members.push({ id: `mem_${String(++world.sequence).padStart(16, '0')}`, label: body.label, account: me });
      joined.set(name, invite.item);
      return json({ alias: view(name, invite.item) }, 201);
    }
    const named = url.pathname.match(/^\/api\/user\/aliases\/personal\/([^/]+)(?:\/(invites|members\/(mem_[0-9a-f]{16})))?$/);
    if (named) {
      const name = decodeURIComponent(named[1]), item = record(name), action = named[2] ? 'share' : request.method === 'GET' ? 'read' : 'write';
      if (!need(`aliases:${action}`)) return error(403, 'forbidden');
      if (!item) return error(404, 'alias_not_found');
      if (joined.has(name) && !actor(item) && request.method !== 'DELETE') return error(410, 'share_ended');
      if (named[2] && item.owner !== me) return error(403, 'owner_only');
      if (named[2] === 'invites' && request.method === 'POST') {
        const invite = `${String(++world.sequence).padStart(16, 'i')}.${'s'.repeat(40)}`, code = 'AB2CD-EF3GH';
        world.invites.set(invite, { item, name, code, tries: 5 });
        return json({ invite, code, name, expires_at: '2026-12-26T00:00:00.000Z' }, 201);
      }
      if (named[3] && request.method === 'DELETE') { item.members = item.members.filter(member => member.id !== named[3]); return json({ alias: view(name, item) }); }
      if (!named[2] && request.method === 'GET') return json({ alias: view(name, item) });
      if (!named[2] && request.method === 'DELETE') {
        if (joined.delete(name)) { item.members = item.members.filter(member => member.account !== me); return json({ deleted: true, left: true, name }); }
        aliases.delete(name); return json({ deleted: true, name });
      }
      if (!named[2] && request.method === 'PUT') {
        const body = await request.json();
        if (body.cid !== item.cid && body.expected_cid !== undefined && body.expected_cid !== item.cid) return error(409, 'alias_changed', { current: { cid: item.cid, changed_at: item.log.at(-1).at, changed_by: changedBy(item, item.log.at(-1)) } });
        if (state.changesLeft <= 0) return error(429, 'change_limit');
        if (body.cid !== item.cid) { state.changesLeft--; item.cid = body.cid; item.log.push({ cid: body.cid, at: stamp(), by: actor(item) }); }
        return json({ alias: joined.has(name) ? view(name, item) : alias(name) });
      }
    }
    return error(404, 'not_found');
  }
  return Object.assign(state, { handle });
}
