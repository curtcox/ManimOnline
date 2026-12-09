import { element } from '../../ui/dialog.js';
import { button, field, paidAction, showError } from './common.js';

const PAUSED = { insufficient_balance: 'paused: add funds on cronly', budget_day: "paused: today's job budget is spent", budget_month: "paused: this month's job budget is spent",
  key_budget_day: "paused: this app's daily limit is spent", key_budget_month: "paused: this app's monthly limit is spent", invalid_auth: 'paused: its devicebasedauth.org credential was revoked or expired; save it again',
  job_creator_unknown: 'paused: save it again from this app to authorize it', missing_input: 'paused: missing input', cost_brake: 'paused by cronly for now', deleted: 'deleted' };
/**
 * cronly Jobs panel: list, editor with cron explanation, Run now, Pause/Resume,
 * Remove, triggers, run history and a text-only result viewer. `load(definition)`
 * puts a document-carried job into the editor; only Save applies it.
 */
export function createJobsPanel({ services, container, document = globalThis.document }) {
  const cronly = services.cronly;
  const section = element('section', null, { className: 'fk-connect fk-connect-jobs', 'aria-label': 'Jobs' }, document);
  section.append(element('h2', 'Jobs', {}, document));
  container.append(section);
  if (!cronly) { section.append(element('p', services.reason ?? 'cronly is not enabled for this app.', {}, document)); return { section, load() {}, refresh: async () => [], destroy() { section.remove(); } }; }
  const status = element('p', '', { role: 'status', className: 'fk-connect-status' }, document);
  const name = field('Job name', { autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Job name' }, document);
  const action = field('Action name', { autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Action name' }, document);
  const cron = field('Schedule (cron)', { autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Schedule (cron)', placeholder: '0 9 * * 1' }, document);
  const timezone = field('Time zone', { autocomplete: 'off', 'aria-label': 'Time zone', value: 'UTC' }, document);
  const url = field('Action URL (HTTPS)', { type: 'url', autocomplete: 'off', 'aria-label': 'Action URL' }, document);
  const method = field('Action method', { 'aria-label': 'Action method' }, document, 'select');
  for (const m of ['GET', 'POST']) method.input.append(element('option', m, { value: m }, document));
  const explanation = element('p', '', { className: 'fk-connect-explanation' }, document);
  const fires = element('ul', null, { 'aria-label': 'Next fire times' }, document);
  const jobs = element('ul', null, { className: 'fk-connect-list', 'aria-label': 'Jobs list' }, document);
  const runs = element('ul', null, { className: 'fk-connect-list', 'aria-label': 'Run history' }, document);
  // Untrusted run output: textContent only, never HTML, never followed.
  const result = element('pre', '', { className: 'fk-connect-result', 'aria-label': 'Run result' }, document);
  const hooks = element('ul', null, { className: 'fk-connect-list', 'aria-label': 'Triggers' }, document);
  // A new trigger's URL and secret are credentials: shown once as text, never stored, cleared on the next refresh.
  const receipt = element('pre', '', { className: 'fk-connect-result', 'aria-label': 'New trigger' }, document);
  // Editing keeps the job's other settings (policies, budget, paused state); a save replaces the whole definition.
  let base = {};
  name.input.addEventListener('input', () => { base = {}; });
  const definition = () => ({ ...base, action: action.input.value.trim(), cron: cron.input.value.trim() || null, timezone: timezone.input.value.trim() || 'UTC' });
  const actionDefinition = () => ({ type: 'http', method: method.input.value, url: url.input.value.trim() });
  const explain = button('Explain schedule', async () => {
    try { const value = await cronly.explainCron(cron.input.value, { timezone: timezone.input.value.trim() || undefined }); explanation.textContent = value.explanation; fires.replaceChildren(...value.nextFires.map(t => element('li', t, {}, document))); }
    catch (error) { showError(status, error, document); }
  }, document);
  const editorActions = element('div', null, { className: 'fk-connect-actions' }, document);
  editorActions.append(explain,
    paidAction({ label: 'Save action', document, status, quote: () => services.quote('cronly.actions.save', action.input.value.trim(), actionDefinition()), run: cost => cronly.actions.save(action.input.value.trim(), actionDefinition(), { confirmedCost: cost }) }),
    paidAction({ label: 'Save job', document, status, quote: () => services.quote('cronly.jobs.save', name.input.value.trim(), definition()), run: cost => cronly.jobs.save(name.input.value.trim(), definition(), { confirmedCost: cost }), onDone: () => void refresh() }));
  async function history(jobName) {
    try {
      const { items } = await cronly.runs.list({ job: jobName });
      runs.replaceChildren(...items.map(run => {
        const row = element('li', `${run.status} · ${run.createdAt ?? ''} · ${run.id}`, {}, document);
        row.append(' ', button('View result', async () => {
          try {
            const d = await cronly.runs.get(run.id);
            result.textContent = `${d.outputType ?? 'run'} · HTTP ${d.httpStatus ?? '—'} · ${d.status}${d.contentType ? ` · ${d.contentType}` : ''}\n${d.error ?? d.reason ?? ''}\n\n${d.output}${d.truncated ? '\n… (shortened)' : ''}${d.console ? `\n\nConsole:\n${d.console}` : ''}`;
          } catch (error) { showError(status, error, document); }
        }, document, { 'aria-label': `View result of run ${run.id}` }));
        return row;
      }));
      if (!items.length) runs.replaceChildren(element('li', 'No runs yet.', {}, document));
    } catch (error) { showError(status, error, document); }
  }
  async function triggers(jobName) {
    receipt.textContent = '';
    try {
      const list = await cronly.triggers.list(jobName);
      hooks.replaceChildren(...(list.length ? list.map(t => {
        const item = element('li', `${t.id} · ${t.verify ?? 'plain'} · ${t.rate ?? '—'}/min${t.revoked ? ' · revoked' : ''}`, {}, document);
        if (!t.revoked) item.append(' ', paidAction({ label: 'Revoke', document, status, quote: () => services.quote('cronly.triggers.revoke', jobName, t.id), run: cost => cronly.triggers.revoke(jobName, t.id, { confirmedCost: cost }), onDone: () => void triggers(jobName) }));
        return item;
      }) : [element('li', 'No triggers.', {}, document)]));
    } catch (error) { showError(status, error, document); }
  }
  function addTrigger(jobName, verify) {
    return paidAction({ label: verify ? `Add ${verify === 'github' ? 'GitHub' : 'subetha'} trigger` : 'Add trigger', document, status, quote: () => services.quote('cronly.triggers.create', jobName, verify ? { verify } : {}),
      run: cost => cronly.triggers.create(jobName, verify ? { verify } : {}, { confirmedCost: cost }),
      onDone: created => { void triggers(jobName).then(() => { receipt.textContent = `Copy these now; they are not shown again.\nURL: ${created.url ?? '—'}${created.secret ? `\nSecret: ${created.secret}` : ''}`; }); } });
  }
  function row(job) {
    const paused = job.runtime?.paused ? ` · ${PAUSED[job.runtime.paused] ?? 'paused'}` : job.enabled ? '' : ' · paused';
    const item = element('li', `${job.name} — ${job.cron ?? 'manual'} (${job.timezone})${paused}`, {}, document);
    const tools = element('div', null, { className: 'fk-connect-actions' }, document);
    const toggle = job.enabled ? 'pause' : 'resume';
    // cronly refuses manual runs of paused jobs, so Run now appears only for enabled ones.
    if (job.enabled) tools.append(paidAction({ label: 'Run now', document, status, quote: () => services.quote('cronly.run', job.name, {}), run: cost => cronly.run(job.name, {}, { confirmedCost: cost }), onDone: () => void history(job.name) }));
    tools.append(
      paidAction({ label: job.enabled ? 'Pause' : 'Resume', document, status, quote: () => services.quote(`cronly.jobs.${toggle}`, job.name), run: cost => cronly.jobs[toggle](job.name, { confirmedCost: cost }), onDone: () => void refresh() }),
      paidAction({ label: 'Remove', document, status, quote: () => services.quote('cronly.jobs.remove', job.name), run: cost => cronly.jobs.remove(job.name, { confirmedCost: cost }), onDone: () => void refresh() }),
      button('History', () => void history(job.name), document, { 'aria-label': `History of ${job.name}` }),
      button('Triggers', () => void triggers(job.name), document, { 'aria-label': `Triggers of ${job.name}` }),
      addTrigger(job.name), addTrigger(job.name, 'github'),
      button('Edit', async () => {
        base = cronly.editable(job); name.input.value = job.name; action.input.value = job.action ?? ''; cron.input.value = job.cron ?? ''; timezone.input.value = job.timezone;
        if (job.action) try { const saved = await cronly.actions.get(job.action); if (saved.type === 'http') { url.input.value = saved.url; method.input.value = ['GET', 'POST'].includes(saved.method) ? saved.method : 'GET'; } } catch (error) { showError(status, error, document); }
      }, document, { 'aria-label': `Edit ${job.name}` }));
    item.append(tools); return item;
  }
  async function refresh() {
    try { const list = await cronly.jobs.list(); jobs.replaceChildren(...(list.length ? list.map(row) : [element('li', 'No jobs yet.', {}, document)])); status.textContent = `${list.length} job${list.length === 1 ? '' : 's'}.`; return list; }
    catch (error) { showError(status, error, document); return []; }
  }
  section.append(name.label, action.label, cron.label, timezone.label, url.label, method.label, editorActions, explanation, fires,
    element('p', 'Scheduled jobs run with this app\'s devicebasedauth.org credential. Forgetting this device, or connecting again with wider access, stops them until you save them again.', { className: 'fk-connect-note' }, document),
    button('Refresh jobs', () => void refresh(), document), jobs, element('h3', 'Run history', {}, document), runs, element('h3', 'Result', {}, document), result,
    element('h3', 'Triggers', {}, document), hooks, receipt, status);
  return {
    section, refresh,
    /** Puts a job definition (for example one carried in a document) into the editor. It is not saved. */
    load(value = {}) {
      base = {};
      if (typeof value.name === 'string') name.input.value = value.name;
      if (typeof value.action === 'string') action.input.value = value.action;
      if (typeof value.cron === 'string') cron.input.value = value.cron;
      if (typeof value.timezone === 'string') timezone.input.value = value.timezone;
      if (typeof value.url === 'string') url.input.value = value.url;
      status.textContent = 'Loaded into the editor. Nothing is saved until you choose Save.';
    },
    destroy() { section.remove(); },
  };
}
