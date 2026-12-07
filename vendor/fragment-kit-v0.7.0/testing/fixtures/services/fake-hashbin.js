import { json, authorize, allows } from './common.js';
import { computeCID } from '../../../src/core/cid.js';

const NAME = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/;
const REQUEST_ID = /^[A-Za-z0-9:_-]{1,100}$/;
/**
 * Fake hashbin.org: raw upload with `max_cost_cents` (201 new, 200 extension), the public price calculator,
 * personal aliases and the DBA account summary. Cents, as HashBin sends them; uploads send no money headers.
 * HashBin grants carry no resources. Test fixture only.
 */
export function createFakeHashbin({ centsPerMonth = 2, balanceCents = 500, aliasMonthCents = 1 } = {}) {
  const content = new Map(), aliases = new Map(), purchases = new Map();
  const state = { content, aliases, requests: [], balanceCents, changesLeft: 100, linked: true, corruptCid: false };
  const price = (size, months) => size <= 64 ? 0 : centsPerMonth * months * Math.max(1, Math.ceil(size / (1024 * 1024)));
  const error = (status, code, extra = {}) => json({ error: code, message: code.replace(/_/g, ' '), ...extra }, status);
  const alias = name => ({ name, ...aliases.get(name) });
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
      return json({ personal: [...aliases.keys()].map(alias), global: [], offers: [], changes_left: state.changesLeft, monthly_price_cents: aliasMonthCents, max_months: 120, max_aliases: 100 });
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
      if (aliases.has(body.name)) return error(409, 'name_taken');
      const cost = months * aliasMonthCents;
      if (state.balanceCents < cost) return error(400, 'insufficient_balance', { required_cents: cost });
      state.balanceCents -= cost;
      aliases.set(body.name, { cid: body.cid, paid_through: '2027-12-06T00:00:00.000Z', auto_renew: false, created_at: '2026-12-06T00:00:00.000Z', renewal_months: months });
      const reply = { alias: alias(body.name), charged_cents: cost };
      purchases.set(body.request_id, reply);
      return json(reply, 201);
    }
    const repoint = url.pathname.match(/^\/api\/user\/aliases\/personal\/([^/]+)$/);
    if (repoint && request.method === 'PUT') {
      if (!need('aliases:write')) return error(403, 'forbidden');
      const name = decodeURIComponent(repoint[1]), body = await request.json();
      if (!aliases.has(name)) return error(404, 'not_found');
      if (state.changesLeft <= 0) return error(429, 'change_limit');
      state.changesLeft--;
      aliases.get(name).cid = body.cid;
      return json({ alias: alias(name) });
    }
    return error(404, 'not_found');
  }
  return Object.assign(state, { handle });
}
