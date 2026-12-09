import { ServiceError } from './errors.js';
import { createNames } from './names.js';
import { costOf, usd } from './transport.js';

const SERVICE = 'cronly';
const NAME = /^[a-z0-9-]{1,64}$/;
// Manual ids are `<account>:<job>:manual:<crd_…>:<key>`; webhook ids add `:se:<id>` or `:gh:<delivery>`.
const RUN_ID = /^[A-Za-z0-9_.:-]{1,512}$/;
const TRIGGER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ONCE_ID = /^[A-Za-z0-9_-]{16,64}$/;
/** One-time runs' states (cronly docs/one-shot-runs.md). `dispatched` means handed to a run, not that it succeeded. */
export const ONCE_STATES = Object.freeze(['scheduled', 'dispatching', 'dispatched', 'cancelled', 'refused', 'needs_attention']);
/** cronly takes one-time runs at most this far ahead. */
export const ONCE_HORIZON_MS = 30 * 86400 * 1000;
const CURSOR = /^[A-Za-z0-9_.:=+/-]{1,512}$/;
export const RUN_STATUSES = Object.freeze(['queued', 'running', 'success', 'failure', 'expired', 'paused']);
const STATUS_TEXT = /^[a-z_]{1,32}$/;
const FORBIDDEN_HEADERS = ['host', 'connection', 'upgrade', 'content-length', 'transfer-encoding'];
const DBA_TEMPLATE = /^\{\{dba\.(?:hashbin\.org|subetha\.us|devicebasedauth\.org)\}\}$/;
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const bad = what => { throw new ServiceError('invalid', `Invalid ${what}.`, { service: SERVICE }); };
export const text = (value, max) => typeof value === 'string' ? (value.length > max ? value.slice(0, max) + '…' : value) : null;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
function only(value, keys, what) { if (!plain(value) || Object.keys(value).some(k => !keys.includes(k))) bad(what); return value; }
/** cronly money is integer micro-dollars; the kit API speaks USD with at most six decimals. */
const micros = (value, what) => { const n = Math.round(value * 1e6); if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(n) || Math.abs(value * 1e6 - n) > 1e-6) bad(what); return n; };

export function createCronly({ transport, paid, config }) {
  const names = createNames({ service: SERVICE, namespaces: config.namespaces, separator: '--', full: NAME });
  const can = action => { if (!config.actions.includes(action)) throw new ServiceError('forbidden_action', `This app did not ask for cronly ${action} access.`, { service: SERVICE }); };
  const job = name => encodeURIComponent(names.qualify(name).full);
  /** Reads are metered; their cost (even on failure) is recorded in the ledger. */
  async function call(request) {
    try { const result = await transport.send({ service: SERVICE, ...request }); paid.record(costOf(result.headers, result.json)); return result.json ?? {}; }
    catch (error) { if (error instanceof ServiceError && error.cost) paid.record(error.cost); throw error; }
  }

  function definition(value) {
    only(value, ['action', 'cron', 'timezone', 'overlap', 'missed', 'retries', 'enabled', 'budget'], 'job definition');
    const result = { action: names.qualify(value.action).full };
    if (value.cron !== undefined && value.cron !== null && (typeof value.cron !== 'string' || !value.cron.trim() || value.cron.length > 256)) bad('cron expression');
    result.cron = value.cron ?? null;
    if (value.timezone !== undefined) { if (typeof value.timezone !== 'string' || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(value.timezone)) bad('timezone'); result.timezone = value.timezone; }
    if (value.overlap !== undefined) { if (!['skip', 'allow'].includes(value.overlap)) bad('overlap'); result.overlap = value.overlap; }
    if (value.missed !== undefined) { if (!['skip', 'run_once'].includes(value.missed)) bad('missed'); result.missed = value.missed; }
    if (value.retries !== undefined) { if (!integer(value.retries, 0, 3)) bad('retries'); result.retries = value.retries; }
    if (value.enabled !== undefined) { if (typeof value.enabled !== 'boolean') bad('enabled'); result.enabled = value.enabled; }
    if (value.budget !== undefined) { only(value.budget, ['day', 'month'], 'job budget'); result.budget = Object.fromEntries(Object.entries(value.budget).map(([window, usd]) => [window, micros(usd, 'job budget')])); }
    return result;
  }
  function headers(value) {
    if (value === undefined) return;
    if (!plain(value) || Object.keys(value).length > 32) bad('action headers');
    for (const [k, v] of Object.entries(value)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(k) || FORBIDDEN_HEADERS.includes(k.toLowerCase()) || typeof v !== 'string' || v.length > 2048 || /[\r\n]/.test(v)) bad('action headers');
      // `{{dba.<site>}}` makes cronly attach the job's own devicebasedauth.org proof; it is only valid as the whole Authorization value.
      if (v.includes('{{dba.') && !(k.toLowerCase() === 'authorization' && DBA_TEMPLATE.test(v))) bad('action headers');
    }
  }
  /** Scoped grants may save only plain HTTP actions: no variable or secret templates, and input never chooses the host. */
  function action(value) {
    only(value, ['type', 'method', 'url', 'headers', 'body', 'timeout_seconds', 'follow_redirects', 'success_status'], 'action');
    if (value.type !== undefined && value.type !== 'http') bad('action type (only http)');
    let url; try { url = new URL(value.url); } catch { bad('action URL'); }
    if (url.protocol !== 'https:' || url.username || url.password || value.url.length > 2048 || /\{\{/.test(value.url.split('/').slice(0, 3).join('/'))) bad('action URL');
    const method = value.method ?? 'GET';
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) bad('action method');
    headers(value.headers);
    if (value.body !== undefined && (typeof value.body !== 'string' || value.body.length > 32768 || (value.body.length && ['GET', 'HEAD'].includes(method)))) bad('action body');
    if (value.timeout_seconds !== undefined && !integer(value.timeout_seconds, 1, 30)) bad('action timeout');
    if (value.follow_redirects !== undefined && typeof value.follow_redirects !== 'boolean') bad('follow_redirects');
    if (value.success_status !== undefined && (!Array.isArray(value.success_status) || !value.success_status.length || value.success_status.length > 10 || value.success_status.some(r => !Array.isArray(r) || r.length !== 2 || !r.every(n => integer(n, 100, 599)) || r[0] > r[1]))) bad('success_status');
    if (!names.whole && /\{\{\s*(?:var|secret)\./.test(JSON.stringify(value))) bad('action (variables and secrets need a whole-account grant)');
    return { type: 'http', ...structuredClone(value) };
  }
  function input(value = {}) {
    if (!plain(value) || Object.keys(value).length > 32) bad('run input');
    for (const [k, v] of Object.entries(value)) if (!/^[a-zA-Z0-9_-]{1,64}$/.test(k) || typeof v !== 'string' || v.length > (k === 'subetha_message' ? 8192 : 2048)) bad('run input');
    if (new TextEncoder().encode(JSON.stringify({ input: value })).length > 8192) bad('run input');
    return { ...value };
  }
  function jobView(name, value, runtime) {
    const parsed = names.parse(name); if (!parsed || !plain(value)) return null;
    const actionName = names.parse(value.action);
    const budget = plain(value.budget) ? Object.fromEntries(['day', 'month'].filter(w => usd(value.budget[w]) !== null).map(w => [w, usd(value.budget[w])])) : {};
    const state = plain(runtime) ? Object.freeze({ nextFire: text(typeof runtime.next_fire === 'number' ? String(runtime.next_fire) : runtime.next_fire, 64), paused: STATUS_TEXT.test(runtime.paused ?? '') ? runtime.paused : null, lastOutcome: text(runtime.last_outcome, 32) }) : null;
    return Object.freeze({ name: parsed.name, fullName: parsed.full, action: actionName?.name ?? null, cron: text(value.cron, 256), timezone: text(value.timezone, 64) ?? 'UTC',
      enabled: value.enabled !== false, overlap: text(value.overlap, 16) ?? 'skip', missed: text(value.missed, 16) ?? 'skip', retries: integer(value.retries, 0, 3) ? value.retries : 0,
      budget: Object.freeze(budget), maxRunCost: usd(value.max_run_microdollars), runtime: state });
  }
  /** The editor needs the whole definition back, so a save never silently resets policies or resumes a paused job. */
  const editable = view => ({ action: view.action, cron: view.cron, timezone: view.timezone, overlap: view.overlap, missed: view.missed, retries: view.retries, enabled: view.enabled, ...(Object.keys(view.budget).length ? { budget: { ...view.budget } } : {}) });
  const time = v => Number.isFinite(v) || (typeof v === 'string' && v.length <= 40) ? v : null;
  function runView(run) {
    if (!plain(run) || typeof run.id !== 'string' || !RUN_ID.test(run.id)) return null;
    const jobName = names.parse(run.job); if (!jobName) return null;
    return Object.freeze({ id: run.id, job: jobName.name, status: STATUS_TEXT.test(run.status ?? '') ? run.status : 'unknown', trigger: text(run.trigger, 32), createdAt: time(run.created_at), scheduledAt: time(run.scheduled_at),
      finishedAt: time(run.finished_at), cost: usd(run.cost_microdollars), httpStatus: integer(run.http_status, 100, 599) ? run.http_status : null, reason: text(run.reason, 512) });
  }
  /** cronly's documented `result` shape. Output is untrusted text: bounded here, rendered with textContent, never run or navigated to. */
  function resultView(result) {
    const view = runView(result); if (!view) return null;
    const output = plain(result.output) ? result.output : null;
    return Object.freeze({ ...view, durationMs: integer(result.duration_ms, 0, 1e9) ? result.duration_ms : null, error: text(result.error, 512),
      outputType: output && STATUS_TEXT.test(output.type ?? '') ? output.type : null, output: text(output?.text, 64 * 1024) ?? '', contentType: text(output?.content_type, 256),
      truncated: output?.truncated === true, console: text(output?.console, 64 * 1024) ?? '' });
  }
  function triggerView(value) {
    if (!plain(value) || typeof value.id !== 'string' || !TRIGGER_ID.test(value.id)) return null;
    return Object.freeze({ id: value.id, rate: integer(value.rate_per_minute, 1, 60) ? value.rate_per_minute : null, revoked: value.revoked === true, verify: ['github', 'subetha'].includes(value.verify) ? value.verify : null });
  }
  // A one-time run is applied with the definition hash and execution price its quote reviewed.
  const reviews = new Map();
  const reviewKey = (name, body) => JSON.stringify([names.qualify(name).full, body.at, body.input]);
  async function quote(operation, args, request) {
    const json = await call({ ...request, query: { ...request.query, dry_run: 1 } });
    let extra = {};
    if (operation === 'cronly.once.schedule') {
      const limit = json.execution_quote_microdollars;
      if (typeof json.definition_hash !== 'string' || !/^[A-Za-z0-9_:.-]{1,128}$/.test(json.definition_hash) || !Number.isSafeInteger(limit) || limit < 0) throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run quote.', { service: SERVICE });
      if (reviews.size > 64) reviews.delete(reviews.keys().next().value);
      reviews.set(reviewKey(args[0], request.body), { hash: json.definition_hash, limit });
      extra = { executionCost: usd(limit) };
    }
    return paid.remember(operation, args, usd(json.price_microdollars) ?? usd(json.quote_microdollars), { sufficient: typeof json.sufficient === 'boolean' ? json.sufficient : null, balance: usd(json.balance_microdollars), ...extra });
  }
  /** `at` as cronly takes it: an explicit UTC instant ending in Z. */
  function onceAt(at) {
    const ms = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : typeof at === 'string' && /Z$/.test(at) ? Date.parse(at) : NaN;
    if (!Number.isSafeInteger(ms)) bad('one-time run time (a Date, epoch milliseconds or a UTC timestamp ending in Z)');
    return new Date(ms).toISOString();
  }
  function onceValue(value) { only(value, ['at', 'input'], 'one-time run'); return { at: onceAt(value.at), ...(value.input !== undefined ? { input: input(value.input) } : {}) }; }
  const onceId = id => { if (typeof id !== 'string' || !ONCE_ID.test(id)) bad('one-time run id'); return id; };
  function onceView(row) {
    if (!plain(row) || typeof row.id !== 'string' || !ONCE_ID.test(row.id)) return null;
    return Object.freeze({ id: row.id, at: time(row.at), state: ONCE_STATES.includes(row.state) ? row.state : 'unknown', runId: typeof row.run_id === 'string' && RUN_ID.test(row.run_id) ? row.run_id : null,
      createdAt: time(row.created_at), finishedAt: time(row.finished_at), reason: text(row.reason, 512), executionLimit: usd(row.execution_limit_microdollars) });
  }
  async function change(operation, args, { confirmedCost, pending } = {}, request) {
    const reservation = paid.reserve(operation, args, confirmedCost, { pending });
    let result;
    // One idempotency key per confirmed call: a network retry of this request can never charge twice.
    try { result = await transport.send({ service: SERVICE, ...request, headers: { 'Idempotency-Key': reservation.key }, paid: reservation }); }
    catch (error) { if (error instanceof ServiceError && error.cost !== undefined) reservation.settle(error.cost); throw error; }
    const json = result.json ?? {};
    // A run is charged later; its reservation is the best known cost.
    const cost = costOf(result.headers, json), held = usd(json.reserved_microdollars);
    reservation.settle(cost === null && held === null ? null : (cost ?? 0) + (held ?? 0));
    return json;
  }
  const requests = {
    'cronly.jobs.save': (name, value) => ({ method: 'PUT', path: `/api/jobs/${job(name)}`, body: definition(value) }),
    'cronly.jobs.pause': name => ({ method: 'POST', path: `/api/jobs/${job(name)}/pause` }),
    'cronly.jobs.resume': name => ({ method: 'POST', path: `/api/jobs/${job(name)}/resume` }),
    'cronly.jobs.remove': name => ({ method: 'DELETE', path: `/api/jobs/${job(name)}` }),
    'cronly.actions.save': (name, value) => ({ method: 'PUT', path: `/api/actions/${job(name)}`, body: action(value) }),
    'cronly.run': (name, value) => ({ method: 'POST', path: `/api/jobs/${job(name)}/run`, body: { input: input(value) } }),
    'cronly.triggers.create': (name, value) => ({ method: 'POST', path: `/api/jobs/${job(name)}/triggers`, body: triggerOptions(value) }),
    'cronly.once.schedule': (name, value) => ({ method: 'POST', path: `/api/jobs/${job(name)}/once`, body: onceValue(value) }),
    'cronly.once.cancel': (name, id) => ({ method: 'DELETE', path: `/api/jobs/${job(name)}/once/${onceId(id)}` }),
    'cronly.triggers.revoke': (name, id) => { if (typeof id !== 'string' || !TRIGGER_ID.test(id)) bad('trigger id'); return { method: 'DELETE', path: `/api/jobs/${job(name)}/triggers/${encodeURIComponent(id)}` }; },
  };
  function triggerOptions(value = {}) {
    only(value, ['rate', 'verify'], 'trigger');
    const rate = value.rate ?? 10;
    if (!integer(rate, 1, 60)) bad('trigger rate');
    if (value.verify !== undefined && !['github', 'subetha'].includes(value.verify)) bad('trigger verification');
    return { rate_per_minute: rate, ...(value.verify ? { verify: { [value.verify]: true } } : {}) };
  }
  const permission = operation => operation === 'cronly.run' || operation.startsWith('cronly.once.') ? 'run' : 'change';
  const arity = operation => operation.endsWith('.save') || ['cronly.run', 'cronly.triggers.create', 'cronly.triggers.revoke', 'cronly.once.schedule', 'cronly.once.cancel'].includes(operation) ? 2 : 1;
  function prepare(operation, args) {
    if (!Object.hasOwn(requests, operation)) throw new ServiceError('invalid', 'Unknown cronly operation.', { service: SERVICE });
    can(permission(operation)); return requests[operation](...args);
  }
  const paidCall = operation => paid.gated(async (...all) => {
    const args = all.slice(0, arity(operation)), options = all[arity(operation)] ?? {};
    return change(operation, args, options, prepare(operation, args));
  });
  const defaults = { 'cronly.run': {}, 'cronly.triggers.create': {} };
  return Object.freeze({
    names, editable,
    operations: Object.freeze(Object.keys(requests)),
    async quote(operation, ...args) { if (Object.hasOwn(defaults, operation) && args.length < 2) args = [args[0], defaults[operation]]; return quote(operation, args, prepare(operation, args)); },
    jobs: Object.freeze({
      async list({ signal } = {}) {
        can('read');
        const items = [];
        for (const namespace of names.namespaces) {
          const json = await call({ path: '/api/jobs', query: names.whole ? {} : { prefix: namespace + '--' }, signal });
          if (!Array.isArray(json.items) || json.items.length > 1000) throw new ServiceError('invalid_response', 'cronly sent an invalid job list.', { service: SERVICE });
          for (const entry of json.items) { const view = plain(entry) && jobView(entry.name, entry.value, entry.runtime); if (view) items.push(view); }
        }
        return items;
      },
      async get(name, { signal } = {}) { can('read'); const json = await call({ path: `/api/jobs/${job(name)}`, signal }); return jobView(json.name, json.value, json.runtime); },
      save: paidCall('cronly.jobs.save'), pause: paidCall('cronly.jobs.pause'), resume: paidCall('cronly.jobs.resume'), remove: paidCall('cronly.jobs.remove'),
    }),
    actions: Object.freeze({
      save: paidCall('cronly.actions.save'),
      /** The saved HTTP action, for the editor. Other action types are shown by type only. */
      async get(name, { signal } = {}) {
        can('read'); const json = await call({ path: `/api/actions/${job(name)}`, signal });
        const parsed = names.parse(json.name), value = json.value;
        if (!parsed || !plain(value)) throw new ServiceError('invalid_response', 'cronly sent an invalid action.', { service: SERVICE });
        const type = STATUS_TEXT.test(value.type ?? 'http') ? value.type ?? 'http' : 'unknown';
        if (type !== 'http') return Object.freeze({ name: parsed.name, type });
        return Object.freeze({ name: parsed.name, type, method: text(value.method, 8) ?? 'GET', url: text(value.url, 8192) ?? '', body: text(value.body, 32768) ?? '', timeoutSeconds: integer(value.timeout_seconds, 1, 30) ? value.timeout_seconds : 10 });
      },
    }),
    run: paid.gated(async (name, value = {}, options = {}) => {
      const args = [name, value];
      const json = await change('cronly.run', args, options, prepare('cronly.run', args));
      if (json.duplicate === true && !json.run) return Object.freeze({ id: typeof json.id === 'string' && RUN_ID.test(json.id) ? json.id : null, job: names.qualify(name).name, status: 'queued', duplicate: true });
      return runView(json.run);
    }),
    runs: Object.freeze({
      /** With `job`: up to 100 full records and a `nextCursor`. Without: the latest 20 summaries in this app's namespaces. */
      async list({ job: name, status, cursor, signal } = {}) {
        can('read');
        if (status !== undefined && !RUN_STATUSES.includes(status)) bad('run status');
        if (cursor !== undefined && (name === undefined || typeof cursor !== 'string' || !CURSOR.test(cursor))) bad('cursor');
        const pages = name !== undefined ? [{ job: names.qualify(name).full, cursor }] : names.whole ? [{}] : names.namespaces.map(ns => ({ prefix: ns + '--' }));
        const items = []; let nextCursor = null;
        for (const query of pages) {
          const json = await call({ path: '/api/runs', query: { ...query, status }, signal });
          if (!Array.isArray(json.items) || json.items.length > 1000) throw new ServiceError('invalid_response', 'cronly sent an invalid run list.', { service: SERVICE });
          items.push(...json.items.map(runView).filter(Boolean));
          if (typeof json.next_cursor === 'string' && CURSOR.test(json.next_cursor)) nextCursor = json.next_cursor;
        }
        return { items, nextCursor, summary: name === undefined };
      },
      async get(id, { signal } = {}) {
        can('read'); if (typeof id !== 'string' || !RUN_ID.test(id)) bad('run id');
        const json = await call({ path: `/api/runs/${encodeURIComponent(id)}`, signal });
        const view = resultView(json.result);
        if (!view) throw new ServiceError('namespace', "That run belongs to a job outside this app's namespaces.", { service: SERVICE });
        return view;
      },
    }),
    /**
     * Webhook triggers. `create` resolves once with `{id, url, secret?}`: the URL carries the trigger token and
     * `secret` (GitHub or subetha verification) is shown only in that receipt. Show both once; never store them.
     */
    triggers: Object.freeze({
      async list(name, { signal } = {}) {
        can('read'); const json = await call({ path: `/api/jobs/${job(name)}/triggers`, signal });
        if (!Array.isArray(json.items) || json.items.length > 100) throw new ServiceError('invalid_response', 'cronly sent an invalid trigger list.', { service: SERVICE });
        return json.items.map(triggerView).filter(Boolean);
      },
      create: paid.gated(async (name, value = {}, options = {}) => {
        const args = [name, value];
        const json = await change('cronly.triggers.create', args, options, prepare('cronly.triggers.create', args));
        const view = triggerView({ id: json.id, rate_per_minute: triggerOptions(value).rate_per_minute });
        let url = null; try { const parsed = new URL(json.url); if (parsed.origin === 'https://cronly.org' && parsed.pathname.startsWith('/hook/')) url = parsed.href; } catch {}
        const secret = text(json.github_secret ?? json.subetha_secret, 256);
        return Object.freeze({ id: view?.id ?? null, rate: view?.rate ?? null, verify: value.verify ?? null, url, ...(secret ? { secret } : {}) });
      }),
      revoke: paidCall('cronly.triggers.revoke'),
    }),
    /**
     * One-time runs of a saved job at a future UTC instant, up to 30 days ahead (cronly docs/one-shot-runs.md).
     * Quote `cronly.once.schedule` first: the quote's `cost` is the scheduling price and `executionCost` the
     * most the run itself may cost, which cronly holds when it runs and refuses to exceed.
     */
    once: Object.freeze({
      schedule: paid.gated(async (name, value, options = {}) => {
        const args = [name, value], request = prepare('cronly.once.schedule', args);
        const reviewed = reviews.get(reviewKey(name, request.body));
        if (!reviewed) throw new ServiceError('quote_required', 'Get a quote for this one-time run first.', { service: SERVICE });
        const json = await change('cronly.once.schedule', args, options, { ...request, body: { ...request.body, definition_hash: reviewed.hash, execution_limit_microdollars: reviewed.limit } });
        const view = onceView(json.once);
        if (!view) throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run.', { service: SERVICE });
        return view;
      }),
      /** Cancels a run not yet started; `already_dispatched` (409) means it may run. Cancelling twice is free. */
      cancel: paid.gated(async (name, id, options = {}) => {
        const json = await change('cronly.once.cancel', [name, id], options, prepare('cronly.once.cancel', [name, id]));
        return onceView(json.once) ?? Object.freeze({ id, state: 'cancelled' });
      }),
      async list(name, { signal } = {}) {
        can('read'); const json = await call({ path: `/api/jobs/${job(name)}/once`, signal });
        if (!Array.isArray(json.items) || json.items.length > 1000) throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run list.', { service: SERVICE });
        return json.items.map(onceView).filter(Boolean);
      },
      async get(name, id, { signal } = {}) {
        can('read'); const json = await call({ path: `/api/jobs/${job(name)}/once/${onceId(id)}`, signal });
        const view = onceView(json.once);
        if (!view) throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run.', { service: SERVICE });
        return view;
      },
    }),
    async explainCron(cron, { timezone, signal } = {}) {
      if (typeof cron !== 'string' || !cron.trim() || cron.length > 256) bad('cron expression');
      const json = await call({ method: 'POST', path: '/api/cron/explain', body: { cron, ...(timezone ? { timezone } : {}) }, signal });
      return Object.freeze({ explanation: text(json.explanation, 1024) ?? '', nextFires: Array.isArray(json.next_fires) ? json.next_fires.slice(0, 10).map(v => text(String(v), 64)) : [] });
    },
  });
}
