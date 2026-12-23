import { KIB, MAX_IMAGE_BYTES } from '../core/limits.js';
import { ALLOWED_IMAGE_MIMES, REPORT_LIMITS, ReportError, encodeBase64Bytes, safeFileName } from './schema.js';

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image encoding failed.')), mime, quality);
  });
}

async function decodeImageSource(blob,
  { createImageBitmap: decodeBitmap = globalThis.createImageBitmap, Image: Img = globalThis.Image, URL: Url = globalThis.URL } = {}) {
  if (typeof decodeBitmap === 'function' && blob.type !== 'image/svg+xml') {
    const bmp = await decodeBitmap(blob);
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close?.() };
  }
  if (typeof Img === 'function' && Url?.createObjectURL) {
    const objectUrl = Url.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Img();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image.'));
        el.src = objectUrl;
      });
      return { source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, close: () => {} };
    } finally { Url.revokeObjectURL(objectUrl); }
  }
  return null;
}

/**
 * Downscale and compress a Blob (upload/paste/drop/screen-capture) into a bounded
 * schema-ready screenshot attachment.
 */
export async function processScreenshotBlob(blob, {
  id = `shot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  name = '',
  caption = '',
  maxDimension = 1440,
  quality = 0.82,
  maxBytes = 750 * KIB,
  mimeType = 'image/webp',
  document: doc = globalThis.document,
} = {}) {
  if (!blob || typeof blob.arrayBuffer !== 'function') throw new ReportError('capture', 'Expected an image file or blob.');
  if (blob.size > MAX_IMAGE_BYTES) throw new ReportError('too-large', 'Source image exceeds the 20 MiB input limit.');
  const inputMime = blob.type || '';
  if (inputMime && !inputMime.startsWith('image/')) throw new ReportError('invalid', 'Only image files can be attached as screenshots.');

  const limit = Math.min(maxBytes, REPORT_LIMITS.screenshotBytes);
  const canCanvas = Boolean(doc?.createElement);

  if (canCanvas) {
    const decoded = await decodeImageSource(blob);
    if (decoded) {
      try {
        if (decoded.width < 1 || decoded.height < 1 || decoded.width * decoded.height > 64_000_000) {
          throw new ReportError('invalid', 'Image dimensions are invalid or too large.');
        }
        let scale = Math.min(1, maxDimension / Math.max(decoded.width, decoded.height));
        const attempts = [
          { scale, mime: mimeType, q: quality },
          { scale, mime: 'image/jpeg', q: Math.min(quality, 0.78) },
          { scale: Math.min(scale, 1024 / Math.max(decoded.width, decoded.height)), mime: 'image/jpeg', q: 0.7 },
          { scale: Math.min(scale, 800 / Math.max(decoded.width, decoded.height)), mime: 'image/jpeg', q: 0.6 },
          { scale: Math.min(scale, 800 / Math.max(decoded.width, decoded.height)), mime: 'image/png', q: undefined },
        ];
        let best = null;
        for (const step of attempts) {
          const width = Math.max(1, Math.round(decoded.width * step.scale));
          const height = Math.max(1, Math.round(decoded.height * step.scale));
          const canvas = doc.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) break;
          if (step.mime === 'image/jpeg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
          }
          ctx.drawImage(decoded.source, 0, 0, width, height);
          let encoded;
          try {
            encoded = await canvasToBlob(canvas, step.mime, step.q);
          } catch { continue; }
          if (!ALLOWED_IMAGE_MIMES.includes(encoded.type)) continue;
          const buf = new Uint8Array(await encoded.arrayBuffer());
          if (!best || buf.byteLength < best.bytes) {
            best = { mime: encoded.type, width, height, bytes: buf.byteLength, data: encodeBase64Bytes(buf) };
          }
          if (buf.byteLength <= limit) break;
        }
        if (best) {
          if (best.bytes > limit) throw new ReportError('too-large', `Compressed screenshot (${best.bytes} B) still exceeds the ${limit} byte limit.`);
          const ext = best.mime === 'image/png' ? 'png' : best.mime === 'image/jpeg' ? 'jpg' : 'webp';
          const baseName = safeFileName((name || blob.name || id).replace(/\.[^.]+$/, ''), 64) || id;
          return {
            id, name: `${baseName}.${ext}`, mime: best.mime, width: best.width, height: best.height, ...(caption ? { caption } : {}),
            bytes: best.bytes, data: best.data,
          };
        }
      } finally { decoded.close(); }
    }
  }

  // Headless / fallback path when canvas is unavailable (e.g., Node tests).
  if (!ALLOWED_IMAGE_MIMES.includes(inputMime)) throw new ReportError('unsupported', 'Image must be PNG, JPEG, or WebP.');
  const raw = new Uint8Array(await blob.arrayBuffer());
  if (raw.byteLength > limit) throw new ReportError('too-large', `Screenshot exceeds the ${limit} byte limit.`);
  const ext = inputMime === 'image/png' ? 'png' : inputMime === 'image/jpeg' ? 'jpg' : 'webp';
  const baseName = safeFileName((name || blob.name || id).replace(/\.[^.]+$/, ''), 64) || id;
  return { id, name: `${baseName}.${ext}`, mime: inputMime, ...(caption ? { caption } : {}), bytes: raw.byteLength, data: encodeBase64Bytes(raw) };
}

/** Capture a single screenshot frame via browser screen/tab capture (getDisplayMedia). */
export async function captureDisplayScreenshot(options = {}) {
  const nav = options.navigator ?? globalThis.navigator;
  const doc = options.document ?? globalThis.document;
  if (!nav?.mediaDevices?.getDisplayMedia || !doc?.createElement) {
    throw new ReportError('unsupported', 'Screen capture is unavailable in this browser. Paste or upload a screenshot instead.');
  }
  let stream;
  try {
    stream = await nav.mediaDevices.getDisplayMedia({ video: { preferCurrentTab: true }, audio: false });
    const video = doc.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    if (!video.videoWidth || !video.videoHeight) {
      await new Promise(resolve => {
        video.onloadeddata = resolve;
        setTimeout(resolve, 400);
      });
    }
    const width = video.videoWidth, height = video.videoHeight;
    if (!width || !height) throw new ReportError('capture', 'Captured screen frame was empty.');
    const canvas = doc.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(video, 0, 0, width, height);
    const rawBlob = await canvasToBlob(canvas, 'image/png');
    return await processScreenshotBlob(rawBlob, { name: 'screen-capture.png', ...options, document: doc });
  } catch (error) {
    if (error instanceof ReportError) throw error;
    throw new ReportError('capture', error?.name === 'NotAllowedError' ? 'Screen capture was cancelled.' : `Screen capture failed: ${error?.message ?? error}`);
  } finally {
    stream?.getTracks?.().forEach(track => track.stop());
  }
}

/** Invoke an app-supplied captureScreenshot() hook (Blob, Canvas, SVG, or screenshot descriptor). */
export async function captureAppScreenshot(captureFn, options = {}) {
  if (typeof captureFn !== 'function') throw new ReportError('unsupported', 'This app does not provide a custom view capture hook.');
  const doc = options.document ?? globalThis.document;
  const result = await captureFn();
  if (!result) throw new ReportError('capture', 'App view capture returned nothing.');
  if (typeof Blob !== 'undefined' && result instanceof Blob) {
    return processScreenshotBlob(result, { name: 'app-view.png', ...options, document: doc });
  }
  if (typeof result.toBlob === 'function') {
    const blob = await canvasToBlob(result, 'image/png');
    return processScreenshotBlob(blob, { name: 'app-view.png', ...options, document: doc });
  }
  if (typeof result.outerHTML === 'string' && String(result.tagName).toLowerCase() === 'svg') {
    const svgBlob = new Blob([result.outerHTML], { type: 'image/svg+xml' });
    return processScreenshotBlob(svgBlob, { name: 'app-view.png', ...options, document: doc });
  }
  if (typeof result.data === 'string' && ALLOWED_IMAGE_MIMES.includes(result.mime)) {
    return {
      id: result.id ?? `shot-${Date.now().toString(36)}`,
      name: result.name ?? 'app-view.png',
      mime: result.mime,
      ...(result.width ? { width: result.width } : {}),
      ...(result.height ? { height: result.height } : {}),
      ...(result.caption || options.caption ? { caption: result.caption ?? options.caption } : {}),
      bytes: result.bytes,
      data: result.data,
    };
  }
  throw new ReportError('capture', 'Unsupported screenshot value returned by app capture hook.');
}
