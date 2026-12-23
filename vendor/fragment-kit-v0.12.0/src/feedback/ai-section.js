import { bytes, formatBytes } from '../core/bytes.js';
import { createPasteFeedbackAssistant } from './ai-handoff.js';
import { createReviewCards } from './ai-review.js';

const isPasteModel = (model, assistant) => assistant.mode === 'paste' || Boolean(model?.ref?.startsWith('paste:'));

/**
 * The optional AI part of the feedback panel: a live assistant when the app has one, or else a prompt to
 * copy and a reply to paste. Nothing is sent without consent, and nothing changes the report until applied.
 * `editor` is the rest of the panel: `capture()`, `restore(state)`, `write(report)` and `changed()`.
 */
export function createAiSection(context, { assistant: initial, buildDraft, editor }) {
  const { element, button, labelled, maxCost, navigator: nav } = context;
  const cards = createReviewCards(context);
  let chosen = initial ?? null; // An assistant, false for none, or null to use the app's or the paste one.
  let paste = null, models = [], session = null, answered = [], beforeApply = null, busy = false;

  const section = element('div', null, { className: 'fk-feedback-section fk-feedback-ai' });
  const picker = element('select', null, { id: 'feedback-ai-model', 'aria-label': 'AI model for report assistant' });
  const destination = element('p', '', { className: 'fk-ai-destination' });
  const cost = maxCost();
  const consent = element('input', null, { type: 'checkbox', id: 'feedback-ai-consent', 'aria-label': 'Allow sending redacted report text to AI' });
  const consentLabel = labelled(consent, ' Allow sending redacted report text (no raw screenshot bytes) to the destination above.');
  const promptDetails = element('details', null), prompt = element('pre', '');
  promptDetails.append(element('summary', 'What will be sent to AI'), prompt);

  const actions = element('div', null, { className: 'fk-feedback-row' });
  const analyze = button('Check completeness (AI)', 'feedback-ai-analyze');
  const optimize = button('Optimize & prune (AI)', 'feedback-ai-optimize');
  const cancel = button('Cancel AI'), undo = button('Undo AI edits', 'feedback-ai-undo');
  actions.append(analyze, optimize, cancel, undo);

  const pasteBox = element('div', null, { className: 'fk-ai-paste' });
  const copyPrompt = button('Copy AI prompt', 'feedback-ai-copy-prompt');
  const reply = element('textarea', null, {
    id: 'feedback-ai-paste-reply', rows: '4', placeholder: 'Paste JSON reply from your chat…', 'aria-label': 'Paste AI JSON reply',
  });
  const reviewReply = button('Review pasted reply', 'feedback-ai-review-paste');
  pasteBox.append(copyPrompt, reply, reviewReply);

  const status = element('p', '', { role: 'status', id: 'feedback-ai-status' });
  const questions = element('div', null, { className: 'fk-entries', id: 'feedback-ai-qa' });
  const proposals = element('div', null, { className: 'fk-entries', id: 'feedback-ai-proposal' });
  const say = text => {
    status.textContent = text;
  };
  cost.hidden = cancel.hidden = undo.hidden = pasteBox.hidden = true;

  /** Fills the section the first time an assistant is allowed; an app that wants none never has the controls. */
  function showSection() {
    section.hidden = chosen === false;
    if (section.hidden || section.childElementCount) return;
    section.append(element('h3', 'AI report assistant (optional)'), picker, destination, cost, consentLabel, promptDetails,
      actions, pasteBox, status, questions, proposals);
  }
  showSection();

  function assistant() {
    if (chosen === false) return null;
    return chosen ?? context.assistant() ?? (paste ??= createPasteFeedbackAssistant({ config: context.config(), type: context.type() }));
  }
  const selectedModel = () => models.find(model => model.ref === picker.value) ?? null;

  /** Consent is for one destination and one version of the report, so any change withdraws it. */
  function refreshDestination() {
    const active = assistant();
    if (!active) return;
    const model = selectedModel(), pasting = isPasteModel(model, active);
    consent.checked = false;
    consentLabel.hidden = pasting;
    cost.hidden = pasting || Boolean(model?.prices);
    pasteBox.hidden = !pasting;
    if (!model) destination.textContent = 'Choose an enabled AI model.';
    else destination.textContent = `${model.destination}${pasting ? '. No network requests or API keys are used.' : ' · review and consent before sending.'}`;
  }
  async function refreshModels() {
    const active = assistant();
    if (!active) return;
    const previous = picker.value;
    models = await active.ai.models({ capability: 'generate' });
    picker.replaceChildren(...models.map(model =>
      element('option', `${model.name ?? model.ref}${model.pinned ? '' : ' (unpinned)'}`, { value: model.ref })));
    if (models.some(model => model.ref === previous)) picker.value = previous;
    refreshDestination();
  }

  function answers() {
    const found = [...answered];
    for (const field of questions.querySelectorAll('textarea[data-question]')) {
      const { question } = field.dataset, answer = field.value.trim();
      if (question && answer && !found.some(item => item.question === question && item.answer === answer)) found.push({ question, answer });
    }
    return found;
  }

  function apply(report) {
    beforeApply = { editor: editor.capture(), answered };
    answered = (report.qa ?? []).map(item => ({ ...item }));
    proposals.replaceChildren();
    questions.replaceChildren();
    undo.hidden = false;
    editor.write(report);
    say('AI suggestions applied. You can undo or edit before saving.');
  }
  const showAnalysis = analysis => questions.replaceChildren(cards.analysis(analysis, editor.changed));
  const showProposal = result => proposals.replaceChildren(cards.proposal(result, {
    onApply: () => apply(result.preview),
    onDismiss() {
      proposals.replaceChildren();
      say('AI proposal dismissed.');
    },
  }));

  async function prepare(active, kind, report) {
    session = kind === 'analyze' ? await active.prepareAnalysis(report) : await active.prepareOptimization(report, answers());
    prompt.textContent = session.prompt;
    say(`Prompt ready (${formatBytes(bytes(session.prompt).byteLength)}). Copy it, run in your chat, and paste the JSON reply below.`);
  }
  async function send(active, kind, report, model) {
    say(kind === 'analyze' ? 'Analyzing report completeness…' : 'Optimizing and pruning report…');
    active.ai.consent(model.destination, true);
    const request = { report, model: model.ref, ...(model.prices ? {} : { confirmedCost: Number(cost.value) }) };
    const result = kind === 'analyze' ? await active.analyze(request) : await active.optimize({ ...request, answers: answers() });
    prompt.textContent = result.session.prompt;
    if (kind === 'analyze') {
      showAnalysis(result);
      say('Completeness check ready. Answer any helpful questions, then optionally Optimize & prune.');
    } else {
      showProposal(result);
      say('Optimization ready. Review changes before applying.');
    }
  }
  function setBusy(next) {
    busy = analyze.disabled = optimize.disabled = next;
    cancel.hidden = !next;
  }
  async function run(kind) {
    const active = assistant(), model = selectedModel();
    if (busy || !active) return;
    if (!model) {
      say('Choose an enabled AI model first.');
      return;
    }
    const pasting = isPasteModel(model, active);
    if (!pasting && !consent.checked) {
      say('Review the destination and check the consent box first.');
      return;
    }
    if (!pasting) setBusy(true);
    try {
      const report = buildDraft();
      await (pasting ? prepare(active, kind, report) : send(active, kind, report, model));
    } catch (error) { say(error.message); } finally {
      if (!pasting) setBusy(false);
    }
  }

  picker.onchange = refreshDestination;
  analyze.onclick = () => run('analyze');
  optimize.onclick = () => run('optimize');
  cancel.onclick = () => {
    assistant()?.cancel?.();
    say('AI request cancelled.');
  };
  copyPrompt.onclick = async () => {
    if (!session) {
      say('Click Check completeness or Optimize & prune first to prepare a prompt.');
      return;
    }
    try {
      await nav?.clipboard?.writeText(session.prompt);
      say('AI prompt copied. Paste the JSON reply below and click Review pasted reply.');
    } catch (error) { say(error.message); }
  };
  reviewReply.onclick = () => {
    const active = assistant();
    if (!session || !active) {
      say('Prepare a prompt first.');
      return;
    }
    try {
      if (session.kind === 'analyze') {
        showAnalysis(active.reviewAnalysis(session, reply.value));
        say('Pasted analysis reviewed.');
      } else {
        showProposal(active.reviewOptimization(session, reply.value));
        say('Pasted optimization reviewed. Apply explicitly if it looks good.');
      }
    } catch (error) { say(error.message); }
  };
  undo.onclick = () => {
    if (!beforeApply) return;
    const previous = beforeApply;
    beforeApply = null;
    answered = previous.answered;
    undo.hidden = true;
    editor.restore(previous.editor);
    say('AI edits undone.');
  };

  return Object.freeze({
    section,
    answers,
    refreshModels,
    refreshDestination,
    cancel: () => assistant()?.cancel?.(),
    setAssistant(next) {
      chosen = next ?? null;
      showSection();
      void refreshModels();
    },
  });
}
