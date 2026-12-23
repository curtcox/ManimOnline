import { ServiceError } from './errors.js';
import { createNames } from './names.js';
import { clipText, createServiceCalls, invalidInput } from './service.js';
import { LIMITS, ONCE_ID, ONCE_STATES, RUN_ID, STATUS_TEXT, createCronlyViews } from './cronly-views.js';
import { costOf, usd } from './transport.js';
import { SERVICES } from './config.js';
import { HEADER_NAME, ID, checkShape, isInteger, isPlainObject } from '../core/validate.js';
import { MAX_URL_CHARS } from '../core/limits.js';

const SERVICE = 'cronly';
const NAME = /^[a-z0-9-]{1,64}$/;
/** cronly takes one-time runs at most this far ahead. */
export const ONCE_HORIZON_MS = 30 * 86400 * 1000;
const CURSOR = /^[A-Za-z0-9_.:=+/-]{1,512}$/;
export const RUN_STATUSES = Object.freeze(['queued', 'running', 'success', 'failure', 'expired', 'paused']);
const FORBIDDEN_HEADERS = ['host', 'connection', 'upgrade', 'content-length', 'transfer-encoding'];
const DBA_TEMPLATE = /^\{\{dba\.(?:hashbin\.org|subetha\.us|devicebasedauth\.org)\}\}$/;
const bad = invalidInput(SERVICE);
export { ONCE_STATES };
// What an app may save, as data. A refusal names the field that is wrong.
const isFlag = value => typeof value === 'boolean';
const oneOf = values => value => values.includes(value);
function isActionURL(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_CHARS || !URL.canParse(value)) return false;
  const url = new URL(value);
  // Templates may fill the path and query, never choose the host.
  return url.protocol === 'https:' && !url.username && !url.password && !value.split('/').slice(0, 3).join('/').includes('{{');
}
const isStatusRange = range => Array.isArray(range) && range.length === 2 && range.every(status => isInteger(status, 100, 599)) && range[0] <= range[1];
const isCron = value => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const JOB = {
  action: {}, budget: {},
  cron: { test: value => value === null || isCron(value), says: 'cron expression' },
  timezone: { test: value => typeof value === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(value), says: 'timezone' },
  overlap: { test: oneOf(['skip', 'allow']), says: 'overlap' },
  missed: { test: oneOf(['skip', 'run_once']), says: 'missed' },
  retries: { test: value => isInteger(value, 0, 3), says: 'retries' },
  enabled: { test: isFlag, says: 'enabled' },
};
const ACTION = {
  type: { test: oneOf(['http']), says: 'action type (only http)' },
  method: { test: oneOf(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']), says: 'action method' },
  url: { required: true, test: isActionURL, says: 'action URL' },
  headers: {},
  body: { test: value => typeof value === 'string' && value.length <= LIMITS.body, says: 'action body' },
  timeout_seconds: { test: value => isInteger(value, 1, 30), says: 'action timeout' },
  follow_redirects: { test: isFlag, says: 'follow_redirects' },
  success_status: { test: value => Array.isArray(value) && value.length > 0 && value.length <= 10 && value.every(isStatusRange), says: 'success_status' },
};
const ONCE = { at: {}, input: {} };
const TRIGGER = {
  rate: { test: value => isInteger(value, 1, 60), says: 'trigger rate' },
  verify: { test: oneOf(['github', 'subetha']), says: 'trigger verification' },
};
/** Refuses with `Invalid <what the rule says>.`, or `Invalid <label>.` when the fields themselves are wrong. */
const checkInput = (value, shape, label) => checkShape(value, shape, label, (detail, field) => bad(field && shape[field].says ? shape[field].says : label));
/** cronly money is integer micro-dollars; the kit API speaks USD with at most six decimals. */
const micros = (value, what) => {
  const n = Math.round(value * 1e6);
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(n) || Math.abs(value * 1e6 - n) > 1e-6) bad(what);
  return n;
};

export function createCronly({ transport, paid, config }) {
  const names = createNames({ service: SERVICE, namespaces: config.namespaces, separator: '--', full: NAME });
  const { can, call } = createServiceCalls({ service: SERVICE, config, transport, paid });
  const { jobView, runView, resultView, triggerView, onceView } = createCronlyViews({ names });
  const job = name => encodeURIComponent(names.qualify(name).full);

  function definition(value) {
    checkInput(value, JOB, 'job definition');
    const result = { action: names.qualify(value.action).full, cron: value.cron ?? null };
    for (const field of ['timezone', 'overlap', 'missed', 'retries', 'enabled']) if (value[field] !== undefined) result[field] = value[field];
    if (value.budget !== undefined) {
      checkInput(value.budget, { day: {}, month: {} }, 'job budget');
      result.budget = Object.fromEntries(Object.entries(value.budget).map(([window, usd]) => [window, micros(usd, 'job budget')]));
    }
    return result;
  }
  function headers(value) {
    if (value === undefined) return;
    if (!isPlainObject(value) || Object.keys(value).length > 32) bad('action headers');
    for (const [k, v] of Object.entries(value)) {
      if (!HEADER_NAME.test(k) || FORBIDDEN_HEADERS.includes(k.toLowerCase()) || typeof v !== 'string' || v.length > LIMITS.field || /[\r\n]/.test(v))
        bad('action headers');
      // `{{dba.<site>}}` makes cronly attach the job's own devicebasedauth.org proof; it is only valid as the whole Authorization value.
      if (v.includes('{{dba.') && !(k.toLowerCase() === 'authorization' && DBA_TEMPLATE.test(v))) bad('action headers');
    }
  }
  /** Scoped grants may save only plain HTTP actions: no variable or secret templates, and input never chooses the host. */
  function action(value) {
    checkInput(value, ACTION, 'action');
    const method = value.method ?? 'GET';
    headers(value.headers);
    if (value.body && ['GET', 'HEAD'].includes(method)) bad('action body');
    if (!names.whole && /\{\{\s*(?:var|secret)\./.test(JSON.stringify(value))) bad('action (variables and secrets need a whole-account grant)');
    return { type: 'http', ...structuredClone(value) };
  }
  function input(value = {}) {
    if (!isPlainObject(value) || Object.keys(value).length > 32) bad('run input');
    for (const [k, v] of Object.entries(value))
      if (!ID.test(k) || typeof v !== 'string' || v.length > (k === 'subetha_message' ? LIMITS.input : LIMITS.field)) bad('run input');
    if (new TextEncoder().encode(JSON.stringify({ input: value })).length > LIMITS.input) bad('run input');
    return { ...value };
  }
  /** The editor needs the whole definition back, so a save never silently resets policies or resumes a paused job. */
  const editable = view => ({
    action: view.action, cron: view.cron, timezone: view.timezone, overlap: view.overlap, missed: view.missed, retries: view.retries,
    enabled: view.enabled, ...(Object.keys(view.budget).length ? { budget: { ...view.budget } } : {}),
  });
  // A one-time run is applied with the definition hash and execution price its quote reviewed.
  const reviews = new Map();
  const reviewKey = (name, body) => JSON.stringify([names.qualify(name).full, body.at, body.input]);
  async function quote(operation, args, request) {
    const json = await call({ ...request, query: { ...request.query, dry_run: 1 } });
    let extra = {};
    if (operation === 'cronly.once.schedule') {
      const limit = json.execution_quote_microdollars;
      if (typeof json.definition_hash !== 'string' || !/^[A-Za-z0-9_:.-]{1,128}$/.test(json.definition_hash) || !Number.isSafeInteger(limit) || limit < 0)
        throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run quote.', { service: SERVICE });
      if (reviews.size > 64) reviews.delete(reviews.keys().next().value);
      reviews.set(reviewKey(args[0], request.body), { hash: json.definition_hash, limit });
      extra = { executionCost: usd(limit) };
    }
    return paid.remember(operation, args, usd(json.price_microdollars) ?? usd(json.quote_microdollars),
      { sufficient: typeof json.sufficient === 'boolean' ? json.sufficient : null, balance: usd(json.balance_microdollars), ...extra });
  }
  /** `at` as cronly takes it: an explicit UTC instant ending in Z. */
  function onceAt(at) {
    const ms = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : typeof at === 'string' && /Z$/.test(at) ? Date.parse(at) : NaN;
    if (!Number.isSafeInteger(ms)) bad('one-time run time (a Date, epoch milliseconds or a UTC timestamp ending in Z)');
    return new Date(ms).toISOString();
  }
  function onceValue(value) {
    checkInput(value, ONCE, 'one-time run');
    return { at: onceAt(value.at), ...(value.input !== undefined ? { input: input(value.input) } : {}) };
  }
  const onceId = id => {
    if (typeof id !== 'string' || !ONCE_ID.test(id)) bad('one-time run id');
    return id;
  };
  async function change(operation, args, { confirmedCost, pending } = {}, request) {
    const reservation = paid.reserve(operation, args, confirmedCost, { pending });
    // One idempotency key per confirmed call: a network retry of this request can never charge twice.
    const result = await paid.attempt(reservation, () =>
      transport.send({ service: SERVICE, ...request, headers: { 'Idempotency-Key': reservation.key }, paid: reservation }));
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
    'cronly.triggers.revoke': (name, id) => {
      if (typeof id !== 'string' || !ID.test(id)) bad('trigger id');
      return { method: 'DELETE', path: `/api/jobs/${job(name)}/triggers/${encodeURIComponent(id)}` };
    },
  };
  function triggerOptions(value = {}) {
    checkInput(value, TRIGGER, 'trigger');
    return { rate_per_minute: value.rate ?? 10, ...(value.verify ? { verify: { [value.verify]: true } } : {}) };
  }
  const permission = operation => operation === 'cronly.run' || operation.startsWith('cronly.once.') ? 'run' : 'change';
  const arity = operation =>
    operation.endsWith('.save')
      || ['cronly.run', 'cronly.triggers.create', 'cronly.triggers.revoke', 'cronly.once.schedule', 'cronly.once.cancel'].includes(operation) ? 2 : 1;
  function prepare(operation, args) {
    if (!Object.hasOwn(requests, operation)) throw new ServiceError('invalid', 'Unknown cronly operation.', { service: SERVICE });
    can(permission(operation));
    return requests[operation](...args);
  }
  const paidCall = operation => paid.gated(async (...all) => {
    const args = all.slice(0, arity(operation)), options = all[arity(operation)] ?? {};
    return change(operation, args, options, prepare(operation, args));
  });
  const defaults = { 'cronly.run': {}, 'cronly.triggers.create': {} };
  return Object.freeze({
    names, editable,
    operations: Object.freeze(Object.keys(requests)),
    async quote(operation, ...args) {
      if (Object.hasOwn(defaults, operation) && args.length < 2) args = [args[0], defaults[operation]];
      return quote(operation, args, prepare(operation, args));
    },
    jobs: Object.freeze({
      async list({ signal } = {}) {
        can('read');
        const items = [];
        for (const namespace of names.namespaces) {
          const json = await call({ path: '/api/jobs', query: names.whole ? {} : { prefix: namespace + '--' }, signal });
          if (!Array.isArray(json.items) || json.items.length > 1000)
            throw new ServiceError('invalid_response', 'cronly sent an invalid job list.', { service: SERVICE });
          for (const entry of json.items) {
            const view = isPlainObject(entry) && jobView(entry.name, entry.value, entry.runtime);
            if (view) items.push(view);
          }
        }
        return items;
      },
      async get(name, { signal } = {}) {
        can('read');
        const json = await call({ path: `/api/jobs/${job(name)}`, signal });
        return jobView(json.name, json.value, json.runtime);
      },
      save: paidCall('cronly.jobs.save'), pause: paidCall('cronly.jobs.pause'), resume: paidCall('cronly.jobs.resume'), remove: paidCall('cronly.jobs.remove'),
    }),
    actions: Object.freeze({
      save: paidCall('cronly.actions.save'),
      /** The saved HTTP action, for the editor. Other action types are shown by type only. */
      async get(name, { signal } = {}) {
        can('read');
        const json = await call({ path: `/api/actions/${job(name)}`, signal });
        const parsed = names.parse(json.name), value = json.value;
        if (!parsed || !isPlainObject(value)) throw new ServiceError('invalid_response', 'cronly sent an invalid action.', { service: SERVICE });
        const type = STATUS_TEXT.test(value.type ?? 'http') ? value.type ?? 'http' : 'unknown';
        if (type !== 'http') return Object.freeze({ name: parsed.name, type });
        return Object.freeze({
          name: parsed.name, type, method: clipText(value.method, 8) ?? 'GET', url: clipText(value.url, 8192) ?? '',
          body: clipText(value.body, LIMITS.body) ?? '',
          timeoutSeconds: isInteger(value.timeout_seconds, 1, 30) ? value.timeout_seconds : 10,
        });
      },
    }),
    run: paid.gated(async (name, value = {}, options = {}) => {
      const args = [name, value];
      const json = await change('cronly.run', args, options, prepare('cronly.run', args));
      if (json.duplicate === true && !json.run)
        return Object.freeze({
          id: typeof json.id === 'string' && RUN_ID.test(json.id) ? json.id : null, job: names.qualify(name).name, status: 'queued',
          duplicate: true,
        });
      return runView(json.run);
    }),
    runs: Object.freeze({
      /** With `job`: up to 100 full records and a `nextCursor`. Without: the latest 20 summaries in this app's namespaces. */
      async list({ job: name, status, cursor, signal } = {}) {
        can('read');
        if (status !== undefined && !RUN_STATUSES.includes(status)) bad('run status');
        if (cursor !== undefined && (name === undefined || typeof cursor !== 'string' || !CURSOR.test(cursor))) bad('cursor');
        const pages = name !== undefined
          ? [{ job: names.qualify(name).full, cursor }]
          : names.whole ? [{}] : names.namespaces.map(ns => ({ prefix: ns + '--' }));
        const items = [];
        let nextCursor = null;
        for (const query of pages) {
          const json = await call({ path: '/api/runs', query: { ...query, status }, signal });
          if (!Array.isArray(json.items) || json.items.length > 1000)
            throw new ServiceError('invalid_response', 'cronly sent an invalid run list.', { service: SERVICE });
          items.push(...json.items.map(runView).filter(Boolean));
          if (typeof json.next_cursor === 'string' && CURSOR.test(json.next_cursor)) nextCursor = json.next_cursor;
        }
        return { items, nextCursor, summary: name === undefined };
      },
      async get(id, { signal } = {}) {
        can('read');
        if (typeof id !== 'string' || !RUN_ID.test(id)) bad('run id');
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
        can('read');
        const json = await call({ path: `/api/jobs/${job(name)}/triggers`, signal });
        if (!Array.isArray(json.items) || json.items.length > 100)
          throw new ServiceError('invalid_response', 'cronly sent an invalid trigger list.', { service: SERVICE });
        return json.items.map(triggerView).filter(Boolean);
      },
      create: paid.gated(async (name, value = {}, options = {}) => {
        const args = [name, value];
        const json = await change('cronly.triggers.create', args, options, prepare('cronly.triggers.create', args));
        const view = triggerView({ id: json.id, rate_per_minute: triggerOptions(value).rate_per_minute });
        let url = null;
        try {
          const parsed = new URL(json.url);
          if (parsed.origin === (config.origin ?? SERVICES.cronly.origin) && parsed.pathname.startsWith('/hook/')) url = parsed.href;
        } catch {}
        const secret = clipText(json.github_secret ?? json.subetha_secret, 256);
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
        const json = await change('cronly.once.schedule', args, options, {
          ...request, body: { ...request.body, definition_hash: reviewed.hash, execution_limit_microdollars: reviewed.limit },
        });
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
        can('read');
        const json = await call({ path: `/api/jobs/${job(name)}/once`, signal });
        if (!Array.isArray(json.items) || json.items.length > 1000)
          throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run list.', { service: SERVICE });
        return json.items.map(onceView).filter(Boolean);
      },
      async get(name, id, { signal } = {}) {
        can('read');
        const json = await call({ path: `/api/jobs/${job(name)}/once/${onceId(id)}`, signal });
        const view = onceView(json.once);
        if (!view) throw new ServiceError('invalid_response', 'cronly sent an invalid one-time run.', { service: SERVICE });
        return view;
      },
    }),
    async explainCron(cron, { timezone, signal } = {}) {
      if (!isCron(cron)) bad('cron expression');
      const json = await call({ method: 'POST', path: '/api/cron/explain', body: { cron, ...(timezone ? { timezone } : {}) }, signal });
      return Object.freeze({
        explanation: clipText(json.explanation, 1024) ?? '',
        nextFires: Array.isArray(json.next_fires) ? json.next_fires.slice(0, 10).map(v => clipText(String(v), 64)) : [],
      });
    },
  });
}
