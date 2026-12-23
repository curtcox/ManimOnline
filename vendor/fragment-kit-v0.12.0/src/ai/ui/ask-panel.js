import { bytes } from '../../core/bytes.js';
import { createElements } from '../../ui/dialog.js';
import { showFailure } from '../../ui/on-error.js';
import { createChangeRequests } from '../change/propose.js';
import { pasteHandoff } from '../connections/paste.js';
import { DEFAULT_MAX_TOKENS } from '../limits.js';
import { createChangeReview } from './change-review.js';

const isPaste = ref => ref.startsWith('paste:');

/** Asks a model for a change to the document. Nothing is sent without consent or applied without acceptance. */
export function createAskPanel({ ai, type, getSnapshot, getFingerprint, onApply, urlState, container, document = globalThis.document }) {
  if (!ai) return null;
  const { element, button, labelled, maxCost } = createElements(document);
  const panel = container ?? element('section', null, { className: 'fk-ai-panel', id: 'ask-panel' });
  panel.classList.add('fk-ai-panel');
  const change = createChangeRequests({ ai, type, getSnapshot, getFingerprint, onApply, urlState });

  const request = element('textarea', null, { 'aria-label': 'Describe a change', placeholder: 'Describe a change…', rows: '3' });
  const picker = element('select', null, { 'aria-label': 'Change model' });
  const destination = element('p', '', { className: 'fk-ai-destination' });
  const cost = maxCost();
  const consent = element('input', null, { type: 'checkbox', 'aria-label': 'Allow sending this document' });
  const consentLabel = labelled(consent, ' Allow sending this document to the destination above.');
  const disclosure = element('details'), promptText = element('pre', '');
  disclosure.append(element('summary', 'What will be sent'), promptText);
  const send = button('Send request', 'ai-send'), cancel = button('Cancel'), undo = button('Undo AI change');
  const status = element('p', 'Describe a change, then review it before accepting.', { role: 'status', 'data-fk-primary-status': '' });
  const stream = element('pre', '', { className: 'fk-ai-stream', 'aria-live': 'off' });
  const paste = element('div', null, { className: 'fk-ai-paste' });
  const copy = button('Copy prompt'), openChat = button('Open chat'), reviewReply = button('Review pasted reply');
  const reply = element('textarea', null, { 'aria-label': 'Paste model reply', placeholder: 'Paste the JSON reply from your chat', rows: '5' });
  paste.append(copy, openChat, reply, reviewReply);
  stream.hidden = undo.disabled = true;

  const say = text => {
    status.textContent = text;
  };
  const failed = (error, target = status) => showFailure(target, error, { doing: 'Asking AI', instructions: true });
  async function attempt(run) {
    try {
      await run();
    } catch (error) { failed(error); }
  }
  const review = createChangeReview({
    type, attempt, say, document,
    onAccept(proposal) {
      change.apply(proposal);
      review.clear();
      undo.disabled = false;
      say('Change accepted. You can undo it or use Back.');
    },
    onRefine(proposal) {
      refinement = proposal;
      request.focus();
      say('Describe your refinement, then send another request.');
    },
    onReject() {
      reset();
      say('Proposal rejected. Your document has not changed.');
    },
  });

  let refinement = null, session = null, handoff = null, models = [], busy = false;
  let generation = 0, disclosureRevision = 0; // Guards against replies and estimates that arrive too late.
  const selected = () => models.find(model => model.ref === picker.value);

  function estimate(model, messages) {
    try {
      return `$${ai.estimate({ model: model.ref, messages, maxTokens: DEFAULT_MAX_TOKENS }).toFixed(6)} estimated maximum`;
    } catch {
      return 'unknown price; confirm a positive maximum cost below';
    }
  }
  /** Shows where the request goes and exactly what is sent. Any change to either withdraws consent. */
  async function refreshDestination() {
    const current = ++disclosureRevision, model = selected();
    consent.checked = false;
    destination.textContent = model ? `${model.destination} · preparing the exact prompt estimate…` : 'Choose a model.';
    cost.hidden = Boolean(model?.prices);
    paste.hidden = !isPaste(picker.value);
    send.hidden = !paste.hidden;
    send.disabled = true;
    try {
      const { prompt, messages } = await change.prepare({ request: request.value || 'Describe the requested change.' });
      if (current !== disclosureRevision) return;
      promptText.textContent = prompt;
      if (model) destination.textContent = `${model.destination} · ${estimate(model, messages)} · ${bytes(prompt).length} prompt bytes`;
    } catch (error) {
      if (current !== disclosureRevision) return;
      failed(error, destination);
    }
    if (!busy) send.disabled = false;
  }
  async function refreshModels() {
    const previous = picker.value;
    models = await ai.models({ capability: 'generate' });
    picker.replaceChildren(...models.map(({ ref, name, pinned }) => element('option', `${name ?? ref}${pinned ? '' : ' (unpinned)'}`, { value: ref })));
    if (models.some(({ ref }) => ref === previous)) picker.value = previous;
    void refreshDestination();
  }
  function reset() {
    disclosureRevision++;
    generation++;
    change.cancel();
    session = refinement = handoff = null;
    review.clear();
    stream.hidden = true;
    busy = send.disabled = false;
  }

  picker.onchange = refreshDestination;
  request.oninput = () => {
    session = handoff = null;
    void refreshDestination();
  };
  send.onclick = async () => {
    if (busy) return;
    const model = selected(), current = ++generation;
    if (!consent.checked) {
      failed(new Error('Review the destination and allow sending first.'));
      return;
    }
    busy = send.disabled = true;
    review.clear();
    stream.textContent = '';
    stream.hidden = false;
    say('Preparing and sending your request…');
    try {
      ai.consent(model.destination);
      const proposal = await change.propose({
        request: request.value, model: model.ref, refine: refinement ?? undefined, maxTokens: DEFAULT_MAX_TOKENS,
        ...(model.prices ? {} : { confirmedCost: Number(cost.value) }),
        onText(delta) {
          if (current === generation) stream.textContent += delta;
        },
      });
      if (current === generation) review.show(proposal);
    } catch (error) {
      if (current === generation) failed(error);
    }
    if (current === generation) busy = send.disabled = false;
  };
  // Clipboard permission is requested in this click before asynchronous prompt hashing.
  // A prepared prompt is required; the first click prepares it, the next copies it.
  copy.onclick = () => attempt(async () => {
    if (session) {
      await handoff.copy();
      say('Prompt copied. Paste it into your chat, then bring the reply back here.');
      return;
    }
    const prepared = await change.prepare({ request: request.value });
    handoff = pasteHandoff(prepared);
    session = prepared;
    promptText.textContent = session.prompt;
    say(`Prompt ready (${handoff.bytes} bytes). Review it, then click Copy prompt again.`);
  });
  openChat.onclick = () => attempt(() => {
    if (!handoff) throw new Error('Prepare the prompt first.');
    handoff.open();
  });
  reviewReply.onclick = () => attempt(() => {
    if (!session) throw new Error('Prepare a prompt first.');
    review.show(change.review(session, reply.value));
  });
  undo.onclick = () => attempt(() => {
    change.undo();
    undo.disabled = true;
    say('AI change undone.');
  });
  cancel.onclick = () => {
    reset();
    say('Request cancelled.');
  };
  const buttons = element('div', null, { className: 'fk-ai-actions' });
  buttons.append(send, cancel, undo);
  panel.append(element('h2', 'Ask for a change'), request, picker, destination, cost, consentLabel, disclosure, buttons, paste, status, stream, review.area);
  void refreshModels();
  return {
    panel, change, refreshModels,
    refreshSnapshot() {
      if (busy || review.pending) say('The document changed. Acceptance will recheck the proposal.');
      else void refreshDestination();
    },
    cancel: reset,
    open() {
      void refreshDestination();
      request.focus();
    },
    destroy() {
      reset();
      panel.remove();
    },
  };
}
