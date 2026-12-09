import { element, download } from '../ui/dialog.js';
import { qrSvg, qrPng } from '../qr/encode.js';
import { encodeQrSequence, QR_SEQUENCE_PRESETS } from '../qr/sequence.js';

const formatBytes = size => size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1024 / 1024).toFixed(1)} MiB`;

/**
 * Visible animated & manually-steppable QR code sequence player.
 * Respects prefers-reduced-motion by starting paused when reduced motion is requested.
 */
export function createQrSequencePlayer({
  container = null,
  slug = 'report',
  onPresetChange = null,
  document: doc = globalThis.document,
  window: win = globalThis.window,
  timers = globalThis,
} = {}) {
  const root = container ?? element('div', null, { className: 'fk-qr-player' }, doc);
  root.classList.add('fk-qr-player');

  const meta = element('p', '', { className: 'fk-entry-meta', role: 'status' }, doc);
  const stage = element('div', null, { className: 'fk-qr', 'aria-label': 'QR code sequence frame' }, doc);
  const frameLabel = element('span', 'Frame 0 / 0', { className: 'fk-qr-frame-label' }, doc);
  const scrubber = element('input', null, { type: 'range', min: '1', max: '1', value: '1', 'aria-label': 'QR frame number', className: 'fk-qr-scrubber' }, doc);

  const controls = element('div', null, { className: 'fk-qr-controls' }, doc);
  const prevBtn = element('button', 'Prev', { type: 'button' }, doc);
  const playBtn = element('button', 'Play', { type: 'button' }, doc);
  const nextBtn = element('button', 'Next', { type: 'button' }, doc);

  const fpsSelect = element('select', null, { 'aria-label': 'Playback speed (frames per second)' }, doc);
  for (const fps of [1, 2, 4, 6]) {
    const opt = element('option', `${fps} fps`, { value: String(fps) }, doc);
    if (fps === 2) opt.selected = true;
    fpsSelect.append(opt);
  }

  const presetSelect = element('select', null, { 'aria-label': 'QR code density' }, doc);
  for (const [key, spec] of Object.entries(QR_SEQUENCE_PRESETS)) {
    const opt = element('option', spec.label, { value: key }, doc);
    if (key === 'balanced') opt.selected = true;
    presetSelect.append(opt);
  }

  const svgBtn = element('button', 'Frame SVG', { type: 'button' }, doc);
  const pngBtn = element('button', 'Frame PNG', { type: 'button' }, doc);
  controls.append(prevBtn, playBtn, nextBtn, fpsSelect, presetSelect, svgBtn, pngBtn);
  root.append(meta, stage, frameLabel, scrubber, controls);

  let sequence = null, index = 0, timer = null, playing = false, revision = 0, lastPayload = null;

  function stop() {
    playing = false;
    if (timer !== null) { timers.clearInterval(timer); timer = null; }
    playBtn.textContent = 'Play';
  }

  function renderFrame() {
    if (!sequence) {
      stage.replaceChildren();
      frameLabel.textContent = 'No QR sequence ready.';
      prevBtn.disabled = nextBtn.disabled = playBtn.disabled = svgBtn.disabled = pngBtn.disabled = scrubber.disabled = true;
      return;
    }
    const qr = sequence.qrAt(index);
    stage.replaceChildren();
    if (typeof DOMParser === 'function') {
      stage.append(new DOMParser().parseFromString(qrSvg(qr), 'image/svg+xml').documentElement);
    } else {
      stage.textContent = sequence.frameAt(index);
    }
    frameLabel.textContent = `Frame ${index + 1} of ${sequence.total} (QR v${qr.version}, ECC ${sequence.ecc})`;
    scrubber.max = String(sequence.total);
    scrubber.value = String(index + 1);
    const single = sequence.total <= 1;
    prevBtn.disabled = nextBtn.disabled = playBtn.disabled = scrubber.disabled = single;
    svgBtn.disabled = pngBtn.disabled = false;
  }

  function start() {
    if (!sequence || sequence.total <= 1) return;
    stop();
    playing = true;
    playBtn.textContent = 'Pause';
    const fps = Math.max(1, Math.min(10, Number(fpsSelect.value) || 2));
    timer = timers.setInterval(() => {
      if (!sequence) { stop(); return; }
      index = (index + 1) % sequence.total;
      renderFrame();
    }, Math.round(1000 / fps));
  }

  prevBtn.onclick = () => {
    if (!sequence) return;
    stop();
    index = (index - 1 + sequence.total) % sequence.total;
    renderFrame();
  };
  nextBtn.onclick = () => {
    if (!sequence) return;
    stop();
    index = (index + 1) % sequence.total;
    renderFrame();
  };
  playBtn.onclick = () => { if (playing) stop(); else start(); };
  scrubber.oninput = () => {
    if (!sequence) return;
    stop();
    index = Math.max(0, Math.min(sequence.total - 1, Number(scrubber.value) - 1));
    renderFrame();
  };
  fpsSelect.onchange = () => { if (playing) start(); };
  presetSelect.onchange = () => {
    if (onPresetChange) onPresetChange(presetSelect.value);
    else if (lastPayload !== null) void setPayload(lastPayload);
  };
  svgBtn.onclick = () => {
    if (!sequence) return;
    const qr = sequence.qrAt(index);
    download(new Blob([qrSvg(qr)], { type: 'image/svg+xml' }), `${slug}-qr-${index + 1}-of-${sequence.total}.svg`);
  };
  pngBtn.onclick = async () => {
    if (!sequence) return;
    try {
      const qr = sequence.qrAt(index);
      download(await qrPng(qr, 8, doc), `${slug}-qr-${index + 1}-of-${sequence.total}.png`);
    } catch (error) { meta.textContent = error.message; }
  };

  async function setPayload(payload, { preset = presetSelect.value, autoPlay = true } = {}) {
    stop();
    lastPayload = payload;
    presetSelect.value = preset;
    const current = ++revision;
    meta.textContent = 'Encoding QR code sequence…';
    try {
      const seq = await encodeQrSequence(payload, { preset });
      if (current !== revision) return null;
      sequence = seq;
      index = 0;
      const ratio = seq.encoding === 'z' ? `${formatBytes(seq.encodedBytes)} compressed from ${formatBytes(seq.bytes)}` : formatBytes(seq.bytes);
      meta.textContent = `${seq.total} QR frame${seq.total === 1 ? '' : 's'} · ${ratio} · CID ${seq.cid.slice(0, 14)}…`;
      renderFrame();
      const reducedMotion = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      if (autoPlay && seq.total > 1 && !reducedMotion) start();
      return seq;
    } catch (error) {
      if (current !== revision) return null;
      sequence = null;
      renderFrame();
      meta.textContent = error.message;
      return null;
    }
  }

  return Object.freeze({
    root,
    presetSelect,
    setPayload,
    start,
    stop,
    getSequence: () => sequence,
    getIndex: () => index,
    destroy() { stop(); revision++; sequence = null; root.remove(); },
  });
}
