import { createDialog, createElements } from '../../ui/dialog.js';
import { showFailure } from '../../ui/on-error.js';
import { prepareOpenRouterSignIn } from '../connections/oauth.js';
import { createBrowserModelSettings } from './browser-model.js';

const PROVIDERS = ['openrouter', 'openai', 'anthropic', 'gemini'];
const PERIODS = ['total', 'day', 'month'];
/** What each kind of connection means for the person's key and prompts. */
const CONNECTIONS = {
  direct: 'A key pasted here is available to scripts on this page while it is connected. It is kept only in memory and disappears on reload.',
  host: 'Connect on the separate AI host. This page never receives your key.',
  gateway: 'This site supplies gateway authorization. Your prompts pass through its server.',
};

export function createAiSettings({ ai, container, onChange = () => {}, document = globalThis.document }) {
  const dialog = createDialog('AI settings', { document, id: 'ai-settings' });
  const { element, button } = createElements(document);
  const status = element('p', '', { role: 'status' }), spending = element('p', '');
  const say = text => {
    status.textContent = text;
  };
  const failed = error => showFailure(status, error, { doing: 'AI settings', instructions: true });
  async function attempt(run) {
    try {
      await run();
    } catch (error) { failed(error); }
  }

  /* Connection */
  const onHost = ai.connection === 'host';
  const route = element('select', null, { 'aria-label': 'Provider' });
  route.append(...PROVIDERS.map(value => element('option', value, { value })));
  const key = element('input', null, { type: 'password', autocomplete: 'off', 'aria-label': 'API key' });
  const connect = button(onHost ? 'Open AI host' : 'Connect key'), disconnect = button('Disconnect');
  connect.onclick = () => {
    const secret = key.value;
    key.value = '';
    try {
      const pending = ai.connect(route.value, secret);
      pending?.catch(failed);
      say(onHost ? 'Approve this app on the AI host, then return here.' : 'Connected for this session.');
    } catch (error) { failed(error); }
  };
  disconnect.onclick = () => {
    ai.disconnect();
    key.value = '';
    say('Disconnected.');
  };
  const signIn = button('Sign in with OpenRouter');
  let oauth = null;
  signIn.disabled = true;
  async function prepareSignIn() {
    try {
      const callback = new URL(document.defaultView.location.href);
      callback.search = callback.hash = '';
      if (callback.pathname.endsWith('/')) callback.pathname += 'index.html';
      oauth = await prepareOpenRouterSignIn({ callbackURL: callback.href, connect: ai.connect });
      signIn.disabled = false;
    } catch { /* Paste keys remain available. */ }
  }
  signIn.onclick = () => {
    signIn.disabled = true;
    const pending = oauth.start(); // Opens synchronously inside this click.
    pending.then(() => say('OpenRouter connected for this session.'), failed).finally(prepareSignIn);
  };

  /* Spending caps */
  const caps = element('fieldset'), capInputs = {};
  caps.append(element('legend', 'Spending caps (USD)'));
  for (const period of PERIODS) {
    const label = element('label', `${period} `);
    const input = element('input', null, { type: 'number', min: '0', step: '0.01', value: ai.budget.caps[period], 'aria-label': `${period} spending cap` });
    label.append(input);
    caps.append(label);
    capInputs[period] = input;
  }
  const saveCaps = button('Set spending caps');
  saveCaps.onclick = () => attempt(() => {
    ai.budget.configure(Object.fromEntries(PERIODS.map(period => [period, Number(capInputs[period].value)])));
    say('Spending caps updated. The local ledger is a guard; provider limits also apply.');
    onChange();
  });
  caps.append(saveCaps);

  /* Models */
  const ref = element('input', null, { placeholder: 'openai:model-name', 'aria-label': 'Model reference' });
  const base = element('input', null, { placeholder: 'http://localhost:11434/v1/', 'aria-label': 'Local model base URL' });
  const add = button('Add model');
  add.onclick = () => attempt(() => {
    const [provider] = ref.value.split(':');
    const where = provider === 'local' ? { prices: { input: 0, output: 0 }, destination: base.value, baseURL: base.value }
      : { prices: null, destination: provider };
    ai.addModel({ ref: ref.value, capabilities: ['generate', 'decide'], pinned: false, ...where });
    ref.value = '';
    say('Model added. Unknown prices need a maximum cost for each call.');
    onChange();
  });

  dialog.body.append(element('p', CONNECTIONS[ai.connection] ?? 'This deployment offers paste handoff only.'), spending);
  if (ai.connection === 'direct') {
    dialog.body.append(route, key, connect, signIn, disconnect);
    void prepareSignIn();
  } else if (onHost) dialog.body.append(connect, disconnect);
  dialog.body.append(caps, element('h3', 'Add a model'), ref, base,
    element('p', 'Local servers may trigger a browser permission request. Allow access only to a server you control.'), add, status);
  if (ai.browserModelsEnabled) dialog.body.append(...createBrowserModelSettings({ ai, attempt, say, onChange, document }));

  const opener = button('AI settings', 'ai-settings-open');
  opener.onclick = () => {
    const used = ai.budget.spent();
    spending.textContent = `Used or reserved (USD): ${PERIODS.map(period => `${period} ${used[period].toFixed(9)}`).join(' · ')}`;
    dialog.open();
  };
  container?.append(opener);
  return { ...dialog, button: opener };
}
