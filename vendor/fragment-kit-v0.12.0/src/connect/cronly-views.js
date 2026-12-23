import { ID, isInteger, isPlainObject } from '../core/validate.js';
import { KIB } from '../core/limits.js';
import { clipText } from './service.js';
import { usd } from './transport.js';

// Manual ids are `<account>:<job>:manual:<crd_…>:<key>`; webhook ids add `:se:<id>` or `:gh:<delivery>`.
export const RUN_ID = /^[A-Za-z0-9_.:-]{1,512}$/;
export const ONCE_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const STATUS_TEXT = /^[a-z_]{1,32}$/;
/** cronly's own limits, in characters (`input` also in bytes, as a whole). */
export const LIMITS = Object.freeze({ body: 32 * KIB, output: 64 * KIB, input: 8 * KIB, field: 2 * KIB });
/** One-time runs' states (cronly docs/one-shot-runs.md). `dispatched` means handed to a run, not that it succeeded. */
export const ONCE_STATES = Object.freeze(['scheduled', 'dispatching', 'dispatched', 'cancelled', 'refused', 'needs_attention']);

/** What cronly's answers look like to an app: known fields only, bounded, with names inside the app's namespaces. */
export function createCronlyViews({ names }) {
  function jobView(name, value, runtime) {
    const parsed = names.parse(name);
    if (!parsed || !isPlainObject(value)) return null;
    const actionName = names.parse(value.action);
    const budget = isPlainObject(value.budget)
      ? Object.fromEntries(['day', 'month'].filter(w => usd(value.budget[w]) !== null).map(w => [w, usd(value.budget[w])]))
      : {};
    const state = isPlainObject(runtime)
      ? Object.freeze({
        nextFire: clipText(typeof runtime.next_fire === 'number' ? String(runtime.next_fire) : runtime.next_fire, 64),
        paused: STATUS_TEXT.test(runtime.paused ?? '') ? runtime.paused : null, lastOutcome: clipText(runtime.last_outcome, 32),
      })
      : null;
    return Object.freeze({
      name: parsed.name, fullName: parsed.full, action: actionName?.name ?? null, cron: clipText(value.cron, 256),
      timezone: clipText(value.timezone, 64) ?? 'UTC',
      enabled: value.enabled !== false, overlap: clipText(value.overlap, 16) ?? 'skip', missed: clipText(value.missed, 16) ?? 'skip',
      retries: isInteger(value.retries, 0, 3) ? value.retries : 0,
      budget: Object.freeze(budget), maxRunCost: usd(value.max_run_microdollars), runtime: state,
    });
  }
  const time = v => Number.isFinite(v) || (typeof v === 'string' && v.length <= 40) ? v : null;
  function runView(run) {
    if (!isPlainObject(run) || typeof run.id !== 'string' || !RUN_ID.test(run.id)) return null;
    const jobName = names.parse(run.job);
    if (!jobName) return null;
    return Object.freeze({
      id: run.id, job: jobName.name, status: STATUS_TEXT.test(run.status ?? '') ? run.status : 'unknown',
      trigger: clipText(run.trigger, 32), createdAt: time(run.created_at), scheduledAt: time(run.scheduled_at),
      finishedAt: time(run.finished_at), cost: usd(run.cost_microdollars), httpStatus: isInteger(run.http_status, 100, 599) ? run.http_status : null,
      reason: clipText(run.reason, 512),
    });
  }
  /** cronly's documented `result` shape. Output is untrusted text: bounded here, rendered with textContent, never run or navigated to. */
  function resultView(result) {
    const view = runView(result);
    if (!view) return null;
    const output = isPlainObject(result.output) ? result.output : null;
    return Object.freeze({ ...view, durationMs: isInteger(result.duration_ms, 0, 1e9) ? result.duration_ms : null, error: clipText(result.error, 512),
      outputType: output && STATUS_TEXT.test(output.type ?? '') ? output.type : null, output: clipText(output?.text, LIMITS.output) ?? '',
      contentType: clipText(output?.content_type, 256),
      truncated: output?.truncated === true, console: clipText(output?.console, LIMITS.output) ?? '' });
  }
  function triggerView(value) {
    if (!isPlainObject(value) || typeof value.id !== 'string' || !ID.test(value.id)) return null;
    return Object.freeze({
      id: value.id, rate: isInteger(value.rate_per_minute, 1, 60) ? value.rate_per_minute : null, revoked: value.revoked === true,
      verify: ['github', 'subetha'].includes(value.verify) ? value.verify : null,
    });
  }
  function onceView(row) {
    if (!isPlainObject(row) || typeof row.id !== 'string' || !ONCE_ID.test(row.id)) return null;
    return Object.freeze({
      id: row.id, at: time(row.at), state: ONCE_STATES.includes(row.state) ? row.state : 'unknown',
      runId: typeof row.run_id === 'string' && RUN_ID.test(row.run_id) ? row.run_id : null,
      createdAt: time(row.created_at), finishedAt: time(row.finished_at), reason: clipText(row.reason, 512),
      executionLimit: usd(row.execution_limit_microdollars),
    });
  }
  return Object.freeze({ jobView, runView, resultView, triggerView, onceView });
}
