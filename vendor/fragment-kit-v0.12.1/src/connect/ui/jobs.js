import { plural } from '../../ui/words.js';
import { hostText } from '../errors.js';
import { createServicePanel } from './common.js';
import { createTriggerList } from './triggers.js';

const METHODS = ['GET', 'POST'];
const PAUSED = {
  insufficient_balance: 'paused: add funds on cronly',
  budget_day: "paused: today's job budget is spent",
  budget_month: "paused: this month's job budget is spent",
  key_budget_day: "paused: this app's daily limit is spent",
  key_budget_month: "paused: this app's monthly limit is spent",
  invalid_auth: 'paused: its devicebasedauth.org credential was revoked or expired; save it again',
  job_creator_unknown: 'paused: save it again from this app to authorize it',
  missing_input: 'paused: missing input',
  cost_brake: 'paused by cronly for now',
  deleted: 'deleted',
};
/** A run's result as text: it is untrusted, so it is never HTML and never followed. */
function describeRun({ outputType, httpStatus, status, contentType, error, reason, output, truncated, console }) {
  const summary = [outputType ?? 'run', `HTTP ${httpStatus ?? '—'}`, status, contentType].filter(Boolean).join(' · ');
  return `${summary}\n${error ?? reason ?? ''}\n\n${output}${truncated ? '\n… (shortened)' : ''}${console ? `\n\nConsole:\n${console}` : ''}`;
}

/**
 * cronly Jobs panel: list, editor with cron explanation, Run now, Pause/Resume,
 * Remove, triggers, run history and a text-only result viewer. `load(definition)`
 * puts a document-carried job into the editor; only Save applies it.
 */
export function createJobsPanel({ services, container, document = globalThis.document }) {
  const { cronly } = services;
  const ui = createServicePanel({ services, container, title: 'Jobs', className: 'fk-connect-jobs', document });
  const { section, element, say, attempt } = ui;
  if (!cronly) return { ...ui.unavailable(services.reason ?? 'cronly is not enabled for this app.'), load() {}, refresh: async () => [] };

  const fields = {
    name: ui.field('Job name'),
    action: ui.field('Action name'),
    cron: ui.field('Schedule (cron)', { placeholder: '0 9 * * 1' }),
    timezone: ui.field('Time zone', { value: 'UTC' }),
    url: ui.field('Action URL (HTTPS)', { type: 'url', 'aria-label': 'Action URL' }),
    method: ui.field('Action method', {}, 'select'),
  };
  fields.method.input.append(...METHODS.map(value => element('option', value, { value })));
  const read = name => fields[name].input.value.trim();
  function fill(values) {
    for (const [name, value] of Object.entries(values)) if (typeof value === 'string') fields[name].input.value = value;
  }
  // Editing keeps the job's other settings (policies, budget, paused state); a save replaces the whole definition.
  let base = {};
  fields.name.input.addEventListener('input', () => {
    base = {};
  });
  const definition = () => ({ ...base, action: read('action'), cron: read('cron') || null, timezone: read('timezone') || 'UTC' });
  const actionDefinition = () => ({ type: 'http', method: read('method'), url: read('url') });

  const explanation = element('p', '', { className: 'fk-connect-explanation' });
  const fires = ui.list('Next fire times', { className: '' }), jobs = ui.list('Jobs list'), runs = ui.list('Run history');
  const result = element('pre', '', { className: 'fk-connect-result', 'aria-label': 'Run result' });
  const triggers = createTriggerList({ cronly, ui });
  const explain = ui.button('Explain schedule', () => attempt(async () => {
    const { explanation: text, nextFires } = await cronly.explainCron(fields.cron.input.value, { timezone: read('timezone') || undefined });
    explanation.textContent = text;
    fires.replaceChildren(...nextFires.map(time => element('li', time)));
  }));

  function runRow(run) {
    const item = element('li', [run.status, run.createdAt ?? '', run.id].join(' · '));
    item.append(' ', ui.button('View result', () => attempt(async () => {
      result.textContent = describeRun(await cronly.runs.get(run.id));
    }), { 'aria-label': `View result of run ${run.id}` }));
    return item;
  }
  const history = job => attempt(async () => {
    const { items } = await cronly.runs.list({ job });
    runs.replaceChildren(...items.map(runRow));
    if (!items.length) runs.append(element('li', 'No runs yet.'));
  });
  const edit = job => attempt(async () => {
    base = cronly.editable(job);
    fill({ name: job.name, action: job.action ?? '', cron: job.cron ?? '', timezone: job.timezone });
    const action = job.action ? await cronly.actions.get(job.action) : null;
    if (action?.type === 'http') fill({ url: action.url, method: METHODS.includes(action.method) ? action.method : 'GET' });
  });
  function jobRow(job) {
    const { name } = job, reason = job.runtime?.paused;
    const paused = reason ? ` · ${hostText(PAUSED[reason] ?? 'paused', services.hosts)}` : job.enabled ? '' : ' · paused';
    const item = element('li', `${name} — ${job.cron ?? 'manual'} (${job.timezone})${paused}`), then = { onDone: () => void refresh() };
    item.append(ui.actions(
      // cronly refuses manual runs of paused jobs, so Run now appears only for enabled ones.
      ...(job.enabled ? [ui.paid('Run now', 'cronly.run', () => [name, {}], { onDone: () => void history(name) })] : []),
      job.enabled ? ui.paid('Pause', 'cronly.jobs.pause', () => [name], then) : ui.paid('Resume', 'cronly.jobs.resume', () => [name], then),
      ui.paid('Remove', 'cronly.jobs.remove', () => [name], then),
      ui.button('History', () => void history(name), { 'aria-label': `History of ${name}` }),
      ui.button('Triggers', () => void triggers.show(name), { 'aria-label': `Triggers of ${name}` }),
      triggers.addButton(name), triggers.addButton(name, 'github'),
      ui.button('Edit', () => void edit(job), { 'aria-label': `Edit ${name}` })));
    return item;
  }
  async function refresh() {
    const list = await attempt(() => cronly.jobs.list());
    if (!list) return [];
    jobs.replaceChildren(...list.map(jobRow));
    if (!list.length) jobs.append(element('li', 'No jobs yet.'));
    say(`${plural(list.length, 'job')}.`);
    return list;
  }

  const frameHost = services.hosts?.dba ?? 'devicebasedauth.org';
  section.append(...Object.values(fields).map(({ label }) => label),
    ui.actions(explain,
      ui.paid('Save action', 'cronly.actions.save', () => [read('action'), actionDefinition()]),
      ui.paid('Save job', 'cronly.jobs.save', () => [read('name'), definition()], { onDone: () => void refresh() })),
    explanation, fires,
    element('p', `Scheduled jobs run with this app's ${frameHost} credential. Forgetting this device, or connecting again with wider access, `
      + 'stops them until you save them again.', { className: 'fk-connect-note' }),
    ui.button('Refresh jobs', () => void refresh()), jobs, element('h3', 'Run history'), runs, element('h3', 'Result'), result, ...triggers.nodes, ui.status);
  return {
    section, refresh,
    /** Puts a job definition (for example one carried in a document) into the editor. It is not saved. */
    load({ name, action, cron, timezone, url } = {}) {
      base = {};
      fill({ name, action, cron, timezone, url });
      say('Loaded into the editor. Nothing is saved until you choose Save.');
    },
    destroy() { section.remove(); },
  };
}
