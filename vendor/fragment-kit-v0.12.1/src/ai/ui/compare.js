import { contentOptions } from '../../core/content.js';
import { FORMATS } from '../../core/formats.js';
import { getRuntimeContext } from '../../core/runtime-context.js';
import { createDialog, createElements, download } from '../../ui/dialog.js';
import { showFailure } from '../../ui/on-error.js';
import { loadReport } from '../eval/load.js';
import { metrics } from '../eval/metrics.js';
import { createReport } from '../eval/report.js';
import { runEval } from '../eval/runner.js';
import { parseSuite } from '../eval/suite.js';
import { DEFAULT_MAX_TOKENS } from '../limits.js';
import { changePrompt } from '../prompts.js';
import { createOwnComparison } from './compare-own.js';
import { createSavedCases } from './saved-cases.js';

const COLUMNS = ['Model', 'Success (N)', '95% interval', 'Cost / success', 'Time'];
const percent = share => (share * 100).toFixed(0);
const anonymous = index => `Model ${String.fromCharCode(65 + index)}`;

/** `config` (default: the app's registered config) says which hosts and content base report links and loads use. */
export function createCompareModels({ ai, type, suite: input, container, storage, onPublish, getSnapshot, getFingerprint, onApply, urlState, config,
  document = globalThis.document }) {
  const siteSuite = parseSuite(input, type), dialog = createDialog('Compare models', { id: 'ai-compare', document });
  const { element, button, labelled } = createElements(document);
  dialog.body.classList.add('fk-ai-compare');
  const status = element('p', '', { role: 'status' }), results = element('div'), choices = element('div');
  const say = text => {
    status.textContent = text;
  };
  const showProblem = error => showFailure(status, error, { doing: 'Comparing AI models', instructions: true });
  const repeats = element('input', null, { type: 'number', min: 1, max: 100, value: 1, 'aria-label': 'Comparison repeats' });
  const budget = element('input', null, { type: 'number', min: 0, step: '.01', value: 0, 'aria-label': 'Comparison spending cap' });
  const explanation = element('p', 'Results stay on this device. Select 2–4 models; review destinations and the estimate before running.');
  const consent = element('input', null, { type: 'checkbox', 'aria-label': 'Allow comparison requests' });
  const consentLabel = labelled(consent, ' Allow these requests and destinations');
  const run = button('Run comparison'), stop = button('Stop comparison');
  const reveal = button('Reveal model names'), save = button('Export report');

  let models = [], latest = null, controller = null, revealed = false, revision = 0;
  const cases = createSavedCases({ suite: siteSuite, type, storage, say, onChange: estimate, document });
  const selected = () => [...choices.querySelectorAll('input:checked')].map(({ value }) => value);

  /** The most the selected models could cost. A new estimate needs new consent. */
  async function estimate() {
    const current = ++revision, refs = selected(), { cases: planned } = cases.suite();
    consent.checked = false;
    let cost = 0;
    try {
      for (const item of planned) {
        const change = item.kind === 'change';
        const messages = change ? (await changePrompt({ type, snapshot: item.base, request: item.request })).messages
          : [{ role: 'user', content: JSON.stringify({ state: item.state, questions: { answer: item.question } }) }];
        for (const model of refs) {
          cost += ai.estimate({ model, capability: change ? 'generate' : 'decide', messages, maxTokens: DEFAULT_MAX_TOKENS }) * Number(repeats.value);
        }
      }
    } catch {
      if (current === revision) explanation.textContent = 'A selected model has an unknown price. Add a priced model before automated evaluation.';
      return;
    }
    if (current !== revision) return;
    const calls = refs.length * planned.length * Number(repeats.value);
    const destinations = [...new Set(models.filter(({ ref }) => refs.includes(ref)).map(({ destination }) => destination))].join(', ');
    explanation.textContent = `${calls} calls · estimated maximum $${cost.toFixed(6)} · destinations: ${destinations}. Results stay on this device.`;
  }
  async function refresh() {
    models = (await ai.models()).filter(({ ref }) => !ref.startsWith('paste:'));
    choices.replaceChildren(...models.flatMap(model => {
      const box = element('input', null, { type: 'checkbox', value: model.ref });
      box.onchange = estimate;
      return [labelled(box, ` ${model.name ?? model.ref} → ${model.destination}`), element('br')];
    }));
  }
  const row = (tag, values) => {
    const node = element('tr');
    node.append(...values.map(value => element(tag, value)));
    return node;
  };
  function render() {
    results.replaceChildren();
    if (!latest) return;
    const table = element('table');
    table.append(row('th', COLUMNS), ...latest.metrics.rows.map((result, index) => row('td', [
      revealed ? result.model : anonymous(index),
      `${result.successes}/${result.n}`,
      `${percent(result.interval.low)}–${percent(result.interval.high)}%`,
      result.costPerSuccess == null ? 'unknown' : `$${result.costPerSuccess.toFixed(6)}`,
      `${(result.totalMs / 1000).toFixed(2)}s`,
    ])));
    results.append(table, element('p', latest.metrics.conclusion));
    save.disabled = reveal.disabled = false;
  }
  /** Starts a comparison in place of any running one: allows the chosen destinations and returns what to run with. */
  function begin(refs) {
    controller?.abort();
    controller = new AbortController();
    for (const { ref, destination } of models) if (refs.includes(ref)) ai.consent(destination);
    return { models: refs, budget: Number(budget.value), signal: controller.signal };
  }

  run.onclick = async () => {
    const refs = selected();
    if (refs.length < 2 || refs.length > 4 || !consent.checked) {
      say('Select 2–4 models and allow the displayed destinations first.');
      return;
    }
    run.disabled = true;
    revealed = false;
    try {
      latest = await runEval({ ai, type, suite: cases.suite(), ...begin(refs), repeats: Number(repeats.value), storage,
        onProgress: ({ completed }) => say(`${completed} results recorded.`) });
      render();
      say(latest.stopped ? `Stopped: ${latest.stopped}. Completed results are kept.`
        : 'Comparison complete. Models are hidden until you reveal them.');
    } catch (error) {
      showProblem(error);
    } finally { run.disabled = false; }
  };
  stop.onclick = () => controller?.abort();
  reveal.onclick = () => {
    revealed = true;
    render();
  };
  save.disabled = reveal.disabled = true;
  save.onclick = () => {
    const report = latest.format === FORMATS.evalReport ? latest : createReport(latest);
    download(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), 'ai-evaluation.json');
  };
  dialog.dialog.addEventListener('close', () => controller?.abort());
  repeats.oninput = estimate;
  dialog.body.append(explanation, choices, repeats, budget, consentLabel, run, stop, reveal, save, status, results, ...cases.nodes);

  if (getSnapshot && getFingerprint && onApply) {
    const start = () => {
      if (consent.checked) return begin(selected());
      say('Allow the selected destinations first.');
      return null;
    };
    dialog.body.append(...createOwnComparison({
      ai, type, suite: siteSuite, cases, storage, getSnapshot, getFingerprint, onApply, urlState, say, results, start, document,
    }));
  }

  const reportCID = element('input', null, { 'aria-label': 'Evaluation report CID', placeholder: '256t report CID or saved link' });
  const openReport = button('Open report');
  openReport.onclick = async () => {
    try {
      const report = await loadReport(reportCID.value, contentOptions(config ?? getRuntimeContext(document).config));
      latest = { ...report, metrics: metrics(report.results) };
      revealed = true;
      render();
      say('This report is self-reported. Its saved contents are verified; its measurements are not independently verified. '
        + 'Its suite and conditions may differ from local results.');
    } catch (error) { showProblem(error); }
  };
  dialog.body.append(reportCID, openReport);
  if (onPublish) {
    const publish = button('Publish report');
    publish.onclick = () => {
      if (latest) onPublish(createReport(latest));
    };
    dialog.body.append(publish);
  }
  const opener = button('Compare models', 'ai-compare-open');
  opener.onclick = () => {
    void refresh();
    dialog.open();
  };
  container?.append(opener);
  return { ...dialog, button: opener, refresh };
}
