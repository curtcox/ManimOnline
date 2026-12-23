import { KIB } from '../core/limits.js';
import { serializeReport } from './schema.js';

/** Screenshots up to this size go into the QR codes unless the reader says otherwise; more need too many frames. */
const SMALL_SCREENSHOTS = 10 * KIB;

/** The report as a sequence of QR codes, shown under its button while open. */
export function createReportQr(context, { buildDraft, screenshots, say }) {
  const { element, button, labelled } = context;
  const toggle = button('QR code sequence', 'feedback-qr-toggle');
  const area = element('div', null, { className: 'fk-feedback-qr-area', id: 'feedback-qr-area' });
  const include = element('input', null, { type: 'checkbox', id: 'feedback-qr-include-shots' });
  const includeLabel = labelled(include, 'Include screenshots in QR sequence (may require many frames)');
  const container = element('div', null);
  area.append(includeLabel, container);
  area.hidden = true;
  let player = null, revision = 0;

  async function refresh() {
    if (area.hidden) return;
    const { slug, maxBytes } = context.config(), current = ++revision;
    try {
      // Fetched when the codes are first shown: most reports are never sent this way.
      const { createQrSequencePlayer } = await import('./qr-player.js');
      if (current !== revision) return;
      player ??= createQrSequencePlayer({
        container, slug: slug || 'report', onPresetChange: () => { void refresh(); }, document: context.document, window: context.window,
      });
      const { payload } = await serializeReport(buildDraft(), { maxBytes, omitScreenshots: !include.checked, redact: true });
      if (current === revision) await player.setPayload(payload, { preset: player.presetSelect.value, autoPlay: true });
    } catch (error) {
      if (current === revision) say(error.message);
    }
  }
  function stop() {
    revision++;
    player?.stop();
  }
  toggle.onclick = () => {
    area.hidden = !area.hidden;
    if (area.hidden) {
      stop();
      return;
    }
    const shots = screenshots();
    include.checked = shots.length > 0 && shots.reduce((sum, shot) => sum + shot.bytes, 0) <= SMALL_SCREENSHOTS;
    includeLabel.hidden = shots.length === 0;
    void refresh();
  };
  include.onchange = () => {
    void refresh();
  };
  return Object.freeze({ button: toggle, area, refresh, stop,
    destroy() {
      stop();
      player?.destroy();
    },
  });
}
