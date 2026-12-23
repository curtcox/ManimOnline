import { plural } from '../ui/words.js';
import { createDialog, element } from '../ui/dialog.js';
import { processScreenshotBlob } from './collector.js';
import { ReportError } from './schema.js';

function pixelateRegion(ctx, x, y, w, h, blockSize = 12) {
  const rx = Math.max(0, Math.floor(Math.min(x, x + w)));
  const ry = Math.max(0, Math.floor(Math.min(y, y + h)));
  const rw = Math.max(1, Math.min(ctx.canvas.width - rx, Math.ceil(Math.abs(w))));
  const rh = Math.max(1, Math.min(ctx.canvas.height - ry, Math.ceil(Math.abs(h))));
  if (rw < 1 || rh < 1) return;
  const img = ctx.getImageData(rx, ry, rw, rh);
  const d = img.data;
  const step = Math.max(6, Math.min(blockSize, Math.floor(Math.min(rw, rh) / 2) || 6));
  for (let by = 0; by < rh; by += step) {
    for (let bx = 0; bx < rw; bx += step) {
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      const maxY = Math.min(rh, by + step);
      const maxX = Math.min(rw, bx + step);
      for (let py = by; py < maxY; py++) {
        for (let px = bx; px < maxX; px++) {
          const i = (py * rw + px) * 4;
          r += d[i];
          g += d[i + 1];
          b += d[i + 2];
          a += d[i + 3];
          count++;
        }
      }
      if (!count) continue;
      r = Math.round(r / count);
      g = Math.round(g / count);
      b = Math.round(b / count);
      a = Math.round(a / count);
      for (let py = by; py < maxY; py++) {
        for (let px = bx; px < maxX; px++) {
          const i = (py * rw + px) * 4;
          d[i] = r;
          d[i + 1] = g;
          d[i + 2] = b;
          d[i + 3] = a;
        }
      }
    }
  }
  ctx.putImageData(img, rx, ry);
}

/**
 * Pure canvas rendering of redaction/blur/highlight annotation operations onto a 2D context.
 * Redactions and blurs mutate the bitmap irreversibly so sensitive pixels are never saved.
 */
export function applyAnnotationOps(ctx, ops) {
  for (const op of ops) {
    if (!op) continue;
    if (op.tool === 'redact') {
      const rx = Math.min(op.x, op.x + op.w), ry = Math.min(op.y, op.y + op.h);
      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.fillRect(rx, ry, Math.abs(op.w), Math.abs(op.h));
      ctx.restore();
    } else if (op.tool === 'blur') {
      pixelateRegion(ctx, op.x, op.y, op.w, op.h, Math.max(10, Math.round(Math.max(ctx.canvas.width, ctx.canvas.height) / 60)));
    } else if (op.tool === 'highlight') {
      const rx = Math.min(op.x, op.x + op.w), ry = Math.min(op.y, op.y + op.h);
      ctx.save();
      ctx.strokeStyle = '#e02424';
      ctx.lineWidth = Math.max(3, Math.round(Math.max(ctx.canvas.width, ctx.canvas.height) / 260));
      ctx.strokeRect(rx, ry, Math.abs(op.w), Math.abs(op.h));
      ctx.restore();
    }
  }
}

/**
 * Open an interactive canvas dialog allowing the user to irreversibly redact (blackout),
 * pixelate/blur sensitive areas, or highlight regions on an attached screenshot.
 */
export function openScreenshotAnnotator(shot, {
  document: doc = globalThis.document,
  onSave = () => {},
} = {}) {
  if (!doc?.createElement) throw new ReportError('unsupported', 'Screenshot annotation requires a browser canvas.');
  const ui = createDialog(`Annotate / redact ${shot.name}`, {
    id: 'feedback-annotate-dialog',
    document: doc,
    onClose: () => { ui.destroy(); },
  });

  const hint = element('p',
    'Drag on the image to black out or blur sensitive info, or highlight a bug area. Redactions are permanently baked into the saved image.',
    { className: 'fk-entry-meta' }, doc);

  const toolsBar = element('div', null, { className: 'fk-annotate-tools', role: 'toolbar', 'aria-label': 'Screenshot annotation tools' }, doc);
  let activeTool = 'redact';
  const toolButtons = new Map();
  for (const [id, label] of [['redact', 'Redact (blackout)'], ['blur', 'Blur (pixelate)'], ['highlight', 'Highlight box']]) {
    const btn = element('button', label, { type: 'button', 'aria-pressed': String(id === activeTool), 'data-tool': id }, doc);
    btn.onclick = () => {
      activeTool = id;
      for (const [k, b] of toolButtons) b.setAttribute('aria-pressed', String(k === activeTool));
    };
    toolButtons.set(id, btn);
    toolsBar.append(btn);
  }
  const undoBtn = element('button', 'Undo', { type: 'button', id: 'feedback-annotate-undo' }, doc);
  const clearBtn = element('button', 'Clear edits', { type: 'button', id: 'feedback-annotate-clear' }, doc);
  const saveBtn = element('button', 'Save screenshot', { type: 'button', id: 'feedback-annotate-save' }, doc);
  undoBtn.disabled = true;
  clearBtn.disabled = true;
  toolsBar.append(undoBtn, clearBtn, saveBtn);

  const stage = element('div', null, { className: 'fk-annotate-stage' }, doc);
  const canvas = element('canvas', null, { className: 'fk-annotate-canvas', 'aria-label': `Annotate ${shot.name}` }, doc);
  const status = element('p', 'Loading screenshot…', { role: 'status', className: 'fk-entry-meta' }, doc);
  stage.append(canvas);
  ui.body.append(hint, toolsBar, stage, status);

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const ops = [];
  let baseImg = null;
  let dragging = null;

  function redraw(previewOp = null) {
    if (!baseImg || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(baseImg, 0, 0, canvas.width, canvas.height);
    applyAnnotationOps(ctx, previewOp ? [...ops, previewOp] : ops);
    undoBtn.disabled = ops.length === 0;
    clearBtn.disabled = ops.length === 0;
  }

  function pointerCoords(event) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width ? canvas.width / rect.width : 1;
    const scaleY = rect.height ? canvas.height / rect.height : 1;
    return {
      x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * scaleY)),
    };
  }

  canvas.addEventListener('pointerdown', event => {
    if (!baseImg) return;
    event.preventDefault();
    canvas.setPointerCapture?.(event.pointerId);
    const pt = pointerCoords(event);
    dragging = { tool: activeTool, x: pt.x, y: pt.y, w: 0, h: 0 };
    redraw(dragging);
  });
  canvas.addEventListener('pointermove', event => {
    if (!dragging) return;
    event.preventDefault();
    const pt = pointerCoords(event);
    dragging.w = pt.x - dragging.x;
    dragging.h = pt.y - dragging.y;
    redraw(dragging);
  });
  const finishDrag = event => {
    if (!dragging) return;
    event.preventDefault();
    const pt = pointerCoords(event);
    dragging.w = pt.x - dragging.x;
    dragging.h = pt.y - dragging.y;
    if (Math.abs(dragging.w) >= 4 && Math.abs(dragging.h) >= 4) {
      ops.push({ ...dragging });
      status.textContent = `${plural(ops.length, 'edit')} applied. Click Save screenshot to keep.`;
    }
    dragging = null;
    redraw();
  };
  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', () => {
    dragging = null;
    redraw();
  });

  undoBtn.onclick = () => {
    ops.pop();
    redraw();
    status.textContent = ops.length ? `${plural(ops.length, 'edit')} remaining.` : 'All edits undone.';
  };
  clearBtn.onclick = () => {
    ops.length = 0;
    redraw();
    status.textContent = 'Edits cleared.';
  };
  saveBtn.onclick = async () => {
    if (!baseImg) return;
    saveBtn.disabled = true;
    status.textContent = 'Encoding edited screenshot…';
    try {
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not encode edited screenshot.')), shot.mime || 'image/png', 0.88);
      });
      const updated = await processScreenshotBlob(blob, {
        id: shot.id,
        name: shot.name,
        caption: shot.caption ?? '',
        mimeType: shot.mime || 'image/webp',
        document: doc,
      });
      await onSave(updated);
      ui.dialog.close();
    } catch (error) {
      status.textContent = error.message;
      saveBtn.disabled = false;
    }
  };

  const Img = doc.defaultView?.Image ?? globalThis.Image;
  const img = new Img();
  img.onload = () => {
    baseImg = img;
    canvas.width = img.naturalWidth || img.width || shot.width || 1;
    canvas.height = img.naturalHeight || img.height || shot.height || 1;
    redraw();
    status.textContent = 'Ready. Drag across the screenshot to redact, blur, or highlight.';
  };
  img.onerror = () => {
    status.textContent = 'Could not load screenshot image.';
    saveBtn.disabled = true;
  };
  img.src = `data:${shot.mime};base64,${shot.data}`;

  ui.open();
  return ui;
}
