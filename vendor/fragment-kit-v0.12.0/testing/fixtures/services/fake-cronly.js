import { json, authorize, allows, matches } from './common.js';

const RESULT_TEXT_MAX = 8192;
const money = value => Number.isSafeInteger(value) && value >= 0;
/**
 * Fake cronly.org main (J8 money replies, job-scoped DBA grants, documented run `result`):
 * the routes and shapes src/connect/cronly.js uses. Test fixture only.
 */
export function createFakeCronly({ prices = { change: 1000, run: 2000, read: 0, once: 100 }, output = 'ok', balance = 5_000_000, origin = 'https://cronly.org' } = {}) {
  const jobs = new Map(), actions = new Map(), runs = [], triggers = new Map(), idempotent = new Map(), once = new Map();
  const state = { jobs, actions, runs, triggers, once, requests: [], output, linked: true, balance };
  // cronly docs/one-shot-runs.md: the definition a one-time run was reviewed against; editing the job changes it.
  const definitionHash = name => `def_${name}_${JSON.stringify(jobs.get(name)).length}`;
  let sequence = 0;
  // Every JSON reply carries the money fields and headers (src/index.js on main).
  const reply = (value, status = 200, cost = 0) => json({ ...value, cost_microdollars: cost, balance_microdollars: state.balance }, status, { 'x-cost-microdollars': String(cost), 'x-balance-microdollars': String(state.balance) });
  const error = (status, code, extra = {}) => reply({ error: code.replace(/_/g, ' '), code, ...extra }, status);
  async function handle(request, auth) {
    const url = new URL(request.url);
    state.requests.push({ method: request.method, path: url.pathname + url.search, idempotency: request.headers.get('idempotency-key') });
    const access = authorize(request, auth); if (access.error) return access.error;
    if (!state.linked) return json({ error: 'account not linked', code: 'account_not_linked', dba_account: 'acct_fake' }, 403);
    const grant = access.grant(new URL(origin).host);
    const need = (action, resource) => allows(grant, `cronly:${action}`) && (resource === undefined || matches(grant.resources, resource));
    const dry = url.searchParams.get('dry_run') === '1';
    const parts = url.pathname.split('/').slice(1).map(decodeURIComponent);
    const idem = request.headers.get('idempotency-key');
    const charge = (operation, price, extra = {}) => {
      if (dry) return reply({ dry_run: true, operation, quote_microdollars: price, price_microdollars: price, sufficient: state.balance >= price });
      if (state.balance < price) return error(402, 'insufficient_balance', { needed_microdollars: price, required_microdollars: price, deposit_url: 'https://cronly.org/app.html#account' });
      state.balance -= price;
      return reply({ ...extra, quote_microdollars: price }, 200, price);
    };
    if (request.method === 'POST' && url.pathname === '/api/cron/explain') {
      const body = await request.json();
      if (typeof body.cron !== 'string' || body.cron.split(' ').length !== 5) return error(400, 'invalid_cron');
      return reply({ cron: body.cron, timezone: body.timezone ?? 'UTC', explanation: `Runs on schedule "${body.cron}"`, next_fires: [1, 2, 3, 4, 5].map(n => new Date(Date.UTC(2026, 11, n, 9)).toISOString()) });
    }
    if (parts[0] !== 'api') return error(404, 'not_found');
    if (url.pathname === '/api/dba/summary' && request.method === 'GET') {
      // A resource-scoped grant names no account resource, so it cannot read the summary.
      if (!(allows(grant, 'cronly:account:read') || allows(grant, 'cronly:read')) || grant.resources) return error(403, 'forbidden');
      return reply({ credential_spend_version: 1, site: 'cronly.org', account: 'acct_fake', status: 'active', balance_microdollars: state.balance, held_microdollars: 0, spent_today_microdollars: 0, spent_month_microdollars: 0, caps: { daily_microdollars: null, monthly_microdollars: null }, as_of: '2026-12-06T00:00:00.000Z' }, 200, 28);
    }
    if (parts[1] === 'jobs' && parts.length === 2 && request.method === 'GET') {
      if (!need('read')) return error(403, 'forbidden');
      const prefix = url.searchParams.get('prefix') ?? '';
      if (prefix && !/^[a-z0-9-]{1,64}$/.test(prefix)) return error(400, 'invalid_prefix');
      return reply({ items: [...jobs].filter(([name]) => name.startsWith(prefix) && matches(grant.resources, `job:${name}`)).map(([name, value]) => ({ name, value, runtime: { next_fire: value.cron ? '2026-12-07T09:00:00.000Z' : null, paused: value.enabled === false ? 'paused' : null, last_outcome: null } })), prefix });
    }
    if (parts[1] === 'jobs' && parts[2]) {
      const name = parts[2], resource = `job:${name}`;
      if (!/^[a-z0-9-]{1,64}$/.test(name)) return error(400, 'invalid_name');
      if (parts.length === 3 && request.method === 'GET') { if (!need('read', resource)) return error(403, 'forbidden'); return jobs.has(name) ? reply({ name, value: jobs.get(name) }) : error(404, 'not_found'); }
      if (parts.length === 3 && request.method === 'PUT') {
        if (!need('change', resource)) return error(403, 'forbidden');
        const body = await request.json();
        if (typeof body.action !== 'string' || !matches(grant.resources, `action:${body.action}`)) return error(403, 'forbidden');
        if (body.budget && !Object.values(body.budget).every(money)) return error(400, 'invalid_money');
        if (!dry) jobs.set(name, { action: body.action, cron: body.cron, timezone: body.timezone ?? 'UTC', overlap: body.overlap ?? 'skip', missed: body.missed ?? 'skip', retries: body.retries ?? 0, enabled: body.enabled !== false, budget: body.budget ?? {}, creator_key_id: "crd_fake0001" });
        return charge('definitions', prices.change, { changes: [{ kind: 'job', name, operation: 'put' }] });
      }
      if (parts.length === 3 && request.method === 'DELETE') { if (!need('change', resource)) return error(403, 'forbidden'); if (!jobs.has(name)) return error(404, 'not_found'); if (!dry) jobs.delete(name); return charge('definitions', prices.change, { changes: [{ kind: 'job', name, operation: 'delete' }] }); }
      if (parts.length === 4 && request.method === 'POST' && ['pause', 'resume'].includes(parts[3])) {
        if (!need('change', resource)) return error(403, 'forbidden'); if (!jobs.has(name)) return error(404, 'not_found');
        if (!dry) jobs.get(name).enabled = parts[3] === 'resume';
        return charge(`${parts[3]}-job`, prices.change, { changes: [{ kind: 'job', name, operation: 'put' }] });
      }
      if (parts.length === 4 && request.method === 'POST' && parts[3] === 'run') {
        if (!need('run', resource)) return error(403, 'forbidden'); if (!jobs.has(name)) return error(404, 'not_found');
        // A dry run applies the same refusals as a real run.
        if (jobs.get(name).enabled === false) return error(409, 'job_disabled');
        if (dry) return charge('run-job', prices.run);
        if (idem && idempotent.has(`run:${name}:${idem}`)) return reply({ id: idempotent.get(`run:${name}:${idem}`), duplicate: true });
        if (state.balance < prices.run) return error(402, 'insufficient_balance', { needed_microdollars: prices.run, required_microdollars: prices.run, deposit_url: 'https://cronly.org/app.html#account' });
        const now = Date.now(), id = `acct_fake:${name}:manual:crd_fake0001:${idem ?? ++sequence}`;
        const run = { id, job: name, status: 'success', trigger: 'manual', created_at: now, scheduled_at: new Date(now).toISOString(), finished_at: now + 5, cost_microdollars: prices.run, http_status: 200, reason: null, error: null, duration_ms: 5, response_excerpt: state.output, content_type: 'text/plain' };
        runs.unshift(run); if (idem) idempotent.set(`run:${name}:${idem}`, id);
        return reply({ run: { id, job: name, status: 'queued', reserved_microdollars: prices.run, created_at: now, trigger: 'manual' }, reserved_microdollars: prices.run });
      }
      if (parts[3] === 'once') {
        const list = once.get(name) ?? new Map(); once.set(name, list);
        const row = value => Object.fromEntries(Object.entries(value).filter(([k]) => ['id', 'at', 'state', 'run_id', 'created_at', 'finished_at', 'reason', 'execution_limit_microdollars', 'definition_hash'].includes(k)));
        if (parts.length === 4 && request.method === 'GET') { if (!need('read', resource)) return error(403, 'forbidden'); return reply({ items: [...list.values()].map(row) }); }
        if (parts.length === 5 && request.method === 'GET') { if (!need('read', resource)) return error(403, 'forbidden'); return list.has(parts[4]) ? reply({ once: row(list.get(parts[4])) }) : error(404, 'not_found'); }
        if (parts.length === 4 && request.method === 'POST') {
          if (!need('run', resource)) return error(403, 'forbidden'); if (!jobs.has(name)) return error(404, 'not_found');
          const body = await request.json();
          if (Object.keys(body).some(k => !['at', 'input', 'definition_hash', 'execution_limit_microdollars'].includes(k))) return error(400, 'invalid_once');
          const at = Date.parse(body.at);
          if (typeof body.at !== 'string' || !/Z$/.test(body.at) || !(at > Date.now()) || at > Date.now() + 30 * 86400e3) return error(400, 'invalid_once_time');
          if (dry) return reply({ quote_microdollars: prices.once, execution_quote_microdollars: prices.run, definition_hash: definitionHash(name) });
          if (!idem) return error(400, 'idempotency_required');
          const id = `once${idem.replace(/[^A-Za-z0-9]/g, '')}`.padEnd(16, '0').slice(0, 64);
          if (list.has(id)) return reply({ once: row(list.get(id)) });
          if (body.definition_hash !== definitionHash(name) || !(body.execution_limit_microdollars >= prices.run)) return error(409, 'quote_changed');
          if (state.balance < prices.once) return error(402, 'insufficient_balance', { needed_microdollars: prices.once, required_microdollars: prices.once, deposit_url: 'https://cronly.org/app.html#account' });
          state.balance -= prices.once;
          const value = { id, at: new Date(at).toISOString(), state: 'scheduled', created_at: Date.now(), input: body.input ?? {}, execution_limit_microdollars: body.execution_limit_microdollars, definition_hash: body.definition_hash };
          list.set(id, value);
          return reply({ once: row(value), execution_quote_microdollars: prices.run }, 200, prices.once);
        }
        if (parts.length === 5 && request.method === 'DELETE') {
          if (!need('run', resource)) return error(403, 'forbidden');
          const value = list.get(parts[4]); if (!value) return error(404, 'not_found');
          if (!['scheduled', 'cancelled'].includes(value.state)) return error(409, 'already_dispatched');
          const price = value.state === 'cancelled' ? 0 : prices.once;
          if (dry) return reply({ quote_microdollars: price });
          if (value.state === 'scheduled') { state.balance -= price; Object.assign(value, { state: 'cancelled', finished_at: Date.now() }); }
          return reply({ once: row(value) }, 200, price);
        }
      }
      if (parts[3] === 'triggers') {
        if (!jobs.has(name)) return error(404, 'not_found');
        const list = triggers.get(name) ?? []; triggers.set(name, list);
        if (parts.length === 4 && request.method === 'GET') { if (!need('read', resource)) return error(403, 'forbidden'); return reply({ items: list.map(({ id, rate, revoked, verify }) => ({ id, rate_per_minute: rate, revoked, ...(verify ? { verify } : {}) })) }); }
        if (parts.length === 4 && request.method === 'POST') {
          if (!need('change', resource)) return error(403, 'forbidden');
          const body = await request.json(), verify = body.verify?.github ? 'github' : body.verify?.subetha ? 'subetha' : undefined;
          const id = (idem ?? String(++sequence)).replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
          const response = charge('triggers', prices.change);
          if (dry || response.status !== 200) return response;
          list.push({ id, rate: body.rate_per_minute ?? 10, revoked: false, ...(verify ? { verify } : {}) });
          const token = `tk_fake${id}`;
          return reply({ id, token, url: `${origin}/hook/${token}`, ...(verify ? { [`${verify}_secret`]: `${verify === 'github' ? 'ghs' : 'ses'}_cronly_fake${id}` } : {}) }, 200, prices.change);
        }
        if (parts.length === 5 && request.method === 'DELETE') {
          if (!need('change', resource)) return error(403, 'forbidden');
          const trigger = list.find(t => t.id === parts[4]); if (!trigger) return error(404, 'not_found');
          if (!dry) trigger.revoked = true;
          return charge('triggers', prices.change, { id: trigger.id });
        }
      }
    }
    if (parts[1] === 'actions' && parts[2] && parts.length === 3) {
      const resource = `action:${parts[2]}`;
      if (request.method === 'GET') { if (!need('read', resource)) return error(403, 'forbidden'); return actions.has(parts[2]) ? reply({ name: parts[2], value: actions.get(parts[2]) }) : error(404, 'not_found'); }
      if (request.method === 'PUT') {
        if (!need('change', resource)) return error(403, 'forbidden');
        const body = await request.json();
        if (grant.resources && ((body.type ?? 'http') !== 'http' || /\{\{\s*(?:var|secret)\./.test(JSON.stringify(body)))) return error(403, 'resource_scoped_action');
        if (typeof body.body === 'string' && body.body.length > 32768) return error(400, 'invalid_body');
        if (!dry) actions.set(parts[2], { type: 'http', method: body.method ?? 'GET', url: body.url, headers: body.headers ?? {}, body: body.body ?? '', timeout_seconds: body.timeout_seconds ?? 10 });
        return charge('definitions', prices.change, { changes: [{ kind: 'action', name: parts[2], operation: 'put' }] });
      }
    }
    if (parts[1] === 'runs' && parts.length === 2 && request.method === 'GET') {
      if (!need('read')) return error(403, 'forbidden');
      const job = url.searchParams.get('job'), prefix = url.searchParams.get('prefix') ?? '';
      if (url.searchParams.has('cursor') && !job) return error(400, 'invalid_cursor');
      if (job && !matches(grant.resources, `job:${job}`)) return error(403, 'forbidden');
      const summary = ({ response_excerpt: _e, content_type: _c, duration_ms: _d, ...rest }) => rest;
      const visible = runs.filter(r => (job ? r.job === job : r.job.startsWith(prefix)) && matches(grant.resources, `job:${r.job}`));
      return job ? reply({ items: visible.slice(0, 100), next_before: null, next_cursor: null, summary: false }) : reply({ items: visible.slice(0, 20).map(summary), summary: true, note: 'Latest 20 matching summaries.' });
    }
    if (parts[1] === 'runs' && parts.length === 3 && request.method === 'GET') {
      const run = runs.find(r => r.id === parts[2]);
      if (!run) return error(404, 'not_found');
      if (!need('read', `job:${run.job}`)) return error(403, 'forbidden');
      const excerpt = run.response_excerpt;
      return reply({ run, result: { id: run.id, job: run.job, status: run.status, trigger: run.trigger, created_at: run.created_at, scheduled_at: run.scheduled_at, finished_at: run.finished_at, duration_ms: run.duration_ms,
        cost_microdollars: run.cost_microdollars, http_status: run.http_status, error: run.error, reason: run.reason, output: { type: 'http', text: excerpt.slice(0, RESULT_TEXT_MAX), content_type: run.content_type, truncated: excerpt.length > RESULT_TEXT_MAX } } });
    }
    return error(404, 'not_found');
  }
  return Object.assign(state, { handle });
}
