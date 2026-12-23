import { formatBytes } from '../core/bytes.js';
import { openScreenshotAnnotator } from './annotate.js';
import { captureAppScreenshot, captureDisplayScreenshot, processScreenshotBlob } from './collector.js';
import { REPORT_LIMITS } from './schema.js';

/** The part of the feedback panel that takes, captions, annotates and removes screenshots. */
export function createScreenshots(context, { onChange, say }) {
  const { element, button, document: doc, navigator: nav } = context;
  const { captureScreenshot } = context.options;
  let shots = [];

  const bar = element('div', null, { className: 'fk-feedback-row' });
  const upload = element('input', null, {
    type: 'file', accept: 'image/*', multiple: true, id: 'feedback-shot-upload', 'aria-label': 'Upload screenshot',
  });
  const uploadLabel = element('label', 'Add screenshot');
  uploadLabel.append(upload);
  const screenButton = button('Capture screen', 'feedback-shot-screen');
  screenButton.hidden = !nav?.mediaDevices?.getDisplayMedia;
  const appButton = button('Capture app view', 'feedback-shot-app');
  appButton.hidden = typeof captureScreenshot !== 'function';
  bar.append(uploadLabel, screenButton, appButton);
  const hint = element('p', 'Tip: paste (Ctrl/Cmd+V) or drag-and-drop screenshots here. Use Annotate / Redact to black out sensitive info.',
    { className: 'fk-entry-meta' });
  const list = element('div', null, { className: 'fk-screenshot-list', id: 'feedback-shots' });

  function changed() {
    render();
    onChange();
  }
  function annotate(index) {
    try {
      openScreenshotAnnotator(shots[index], {
        document: doc,
        onSave(updated) {
          shots[index] = updated;
          changed();
          say(`Updated ${updated.name} (${formatBytes(updated.bytes)}).`);
        },
      });
    } catch (error) { say(error.message); }
  }
  function card(shot, index) {
    const node = element('div', null, { className: 'fk-screenshot-card' });
    const image = element('img', null, { src: `data:${shot.mime};base64,${shot.data}`, alt: shot.caption || shot.name });
    const dimensions = shot.width && shot.height ? ` · ${shot.width}×${shot.height}` : '';
    const caption = element('input', null, {
      type: 'text', value: shot.caption ?? '', placeholder: 'Optional caption', 'aria-label': `Caption for ${shot.name}`,
    });
    caption.oninput = () => {
      shot.caption = caption.value;
      onChange();
    };
    const annotateButton = button('Annotate / Redact', null, { className: 'fk-screenshot-annotate' });
    annotateButton.onclick = () => annotate(index);
    const remove = button('Remove');
    remove.onclick = () => {
      shots.splice(index, 1);
      changed();
    };
    const actions = element('div', null, { className: 'fk-entry-actions' });
    actions.append(annotateButton, remove);
    node.append(image, element('p', `${shot.name}${dimensions} · ${formatBytes(shot.bytes)}`, { className: 'fk-entry-meta' }), caption, actions);
    return node;
  }
  function render() {
    list.replaceChildren(...shots.map(card));
  }

  function isFull() {
    const full = shots.length >= REPORT_LIMITS.screenshots;
    if (full) say(`At most ${REPORT_LIMITS.screenshots} screenshots can be attached.`);
    return full;
  }
  async function add(take, describe) {
    try {
      const shot = await take();
      shots.push(shot);
      changed();
      say(`${describe(shot)} (${formatBytes(shot.bytes)}).`);
    } catch (error) { say(error.message); }
  }
  async function addFiles(files) {
    for (const file of files) {
      if (isFull()) return;
      say(`Processing ${file.name || 'screenshot'}…`);
      await add(() => processScreenshotBlob(file, { name: file.name, document: doc }), shot => `Attached ${shot.name}`);
    }
  }
  async function capture(trigger, take, done) {
    if (isFull()) return;
    trigger.disabled = true;
    await add(take, () => done);
    trigger.disabled = false;
  }
  upload.onchange = () => {
    const files = [...(upload.files ?? [])];
    upload.value = '';
    void addFiles(files);
  };
  screenButton.onclick = () => capture(screenButton, () => captureDisplayScreenshot({ document: doc, navigator: nav }), 'Captured screen');
  appButton.onclick = () => capture(appButton, () => captureAppScreenshot(captureScreenshot, { document: doc }), 'Captured app view');

  return Object.freeze({
    elements: [bar, hint, list],
    addFiles,
    read: () => shots,
    capture: () => shots.map(shot => ({ ...shot })),
    /** Shows these screenshots in place of the current ones. */
    restore(next) {
      shots = next.map(shot => ({ ...shot }));
      render();
    },
  });
}
