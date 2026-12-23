import { formatBytes } from '../core/bytes.js';
import { quoteSubethaReport, reportFileName, sendSubethaReport, submitReportWebhook } from './export.js';

const PUBLISH_LABEL = 'Save to HashBin (256t)', SUBETHA_LABEL = 'Send via Subetha', WEBHOOK_LABEL = 'Send to endpoint';
const dollars = cost => `$${Number(cost ?? 0).toFixed(4)}`;

/**
 * The buttons that send a report somewhere take two clicks: the first prepares it and says who can read it
 * or what it costs, the second sends it. `reset()` goes back to the first, since the report has changed.
 * `prepare()` resolves to the serialized report and `links()` to what a message may point to.
 */
export function createPublish(context, { prepare, say, onPublished }) {
  const button = context.button(PUBLISH_LABEL, 'feedback-publish');
  let armed = null, publishing = false, revision = 0;

  function reset() {
    armed = null;
    revision++;
    button.textContent = PUBLISH_LABEL;
    button.disabled = !context.store()?.clientId;
  }
  async function arm(store) {
    const current = ++revision;
    button.disabled = true;
    say('Preparing 256t report bundle…');
    try {
      const [bundle] = await Promise.all([prepare(), store.init()]);
      if (current !== revision) {
        say('The report changed while it was being prepared. Save it again.');
        return;
      }
      armed = { payload: bundle.payload, cid: bundle.cid, fileName: reportFileName(bundle.report, bundle.cid), contentType: 'application/json' };
      button.textContent = 'Approve on HashBin';
      say(`Ready (${formatBytes(bundle.bytes)}). Anyone with the 256t link or CID can read the whole report, including any document, logs, `
        + `environment details and screenshots it holds; it is served from ${store.hosts?.content ?? '256t.us'}. `
        + 'HashBin shows retention and price; click Approve on HashBin to publish.');
    } catch (error) { say(error.message); }
    button.disabled = false;
  }
  /** Opens HashBin synchronously: a popup is allowed only during the click. */
  function publish(store) {
    const { payload, ...file } = armed;
    const failed = error => {
      publishing = false;
      say(error.message);
      onPublished(null);
    };
    let pending;
    try {
      pending = store.publish(payload, context.snapshotSource()?.() ?? null, { kind: 'report', ...file });
    } catch (error) {
      failed(error);
      return;
    }
    publishing = true;
    button.disabled = true;
    say('Waiting for approval on HashBin…');
    pending.then(result => {
      publishing = false;
      if (result.redirected) return;
      onPublished(result.cid);
      say('Report published to 256t.');
    }, failed);
  }
  button.onclick = () => {
    const store = context.store();
    if (publishing || !store?.clientId) return;
    if (armed) publish(store);
    else void arm(store);
  };
  return Object.freeze({
    button,
    reset,
    sync() {
      if (armed || publishing) return;
      const ready = Boolean(context.store()?.clientId);
      button.disabled = !ready;
      button.title = ready ? '' : 'HashBin saving needs a registered client ID.';
    },
  });
}

export function createSubethaSend(context, { prepare, say, links }) {
  const button = context.button(SUBETHA_LABEL, 'feedback-subetha');
  let quoted = null;
  function reset() {
    quoted = null;
    button.textContent = SUBETHA_LABEL;
  }
  button.onclick = async () => {
    const services = context.services(), topic = context.subethaTopic();
    if (!services?.available || !services.subetha) return;
    try {
      const { report } = await prepare(), message = { services, topic, report, ...links() };
      button.disabled = true;
      if (!quoted) {
        say('Quoting Subetha send…');
        const { quote } = await quoteSubethaReport(message);
        quoted = { cost: quote.cost };
        button.textContent = `Confirm Subetha send (${dollars(quote.cost)})`;
        say(`Quoted ${dollars(quote.cost)} to notify topic "${topic}". Click again to confirm.`);
      } else {
        const { cost } = quoted;
        quoted = null;
        const sent = await sendSubethaReport({ ...message, confirmedCost: cost });
        reset();
        say(`Notification sent via Subetha${sent?.id ? ` (id ${sent.id})` : ''}.`);
      }
    } catch (error) {
      reset();
      say(error.message);
    }
    button.disabled = false;
  };
  return Object.freeze({
    button,
    reset,
    sync() {
      const services = context.services();
      button.hidden = !(services?.available && services?.subetha);
    },
  });
}

export function createWebhookSend(context, { prepare, say, links }) {
  const button = context.button(WEBHOOK_LABEL, 'feedback-webhook');
  let armed = false;
  function reset() {
    armed = false;
    button.textContent = WEBHOOK_LABEL;
  }
  button.onclick = async () => {
    const url = context.webhookUrl();
    if (!url) return;
    try {
      const { origin } = new URL(url), { report, bytes } = await prepare();
      if (!armed) {
        armed = true;
        button.textContent = `Confirm send to ${origin}`;
        say(`Ready to send redacted report (${formatBytes(bytes)}) to ${origin}. Click again to confirm.`);
        return;
      }
      armed = false;
      button.disabled = true;
      say(`Sending report to ${origin}…`);
      await submitReportWebhook(url, { report, ...links(), headers: context.webhookHeaders(), fetchSource: context.options.fetchSource });
      say(`Report submitted to ${origin}.`);
    } catch (error) { say(error.message); }
    reset();
    button.disabled = false;
  };
  return Object.freeze({
    button,
    reset,
    sync() {
      const url = context.webhookUrl();
      button.hidden = !url;
      if (url && !armed) button.title = URL.canParse(url) ? `Send report to ${new URL(url).origin}` : '';
    },
  });
}
