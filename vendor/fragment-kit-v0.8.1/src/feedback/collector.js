import { ALLOWED_IMAGE_MIMES, REPORT_LIMITS, REPORT_LOG_LEVELS, ReportError, encodeBase64Bytes, redactSensitive, sanitizeUrl } from './schema.js';

function stringifyArg(value, depth = 0, seen = new WeakSet()) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (value instanceof Error) {
    const base = `${value.name || 'Error'}: ${value.message || ''}`.trim();
    const stack = typeof value.stack === 'string' ? value.stack.split('\n').slice(0, 6).join('\n') : '';
    return stack && stack.includes(base) ? stack : stack ? `${base}\n${stack}` : base;
  }
  if (depth >= 2) return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]';
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    try {
      if (Array.isArray(value)) return `[${value.slice(0, 20).map(v => stringifyArg(v, depth + 1, seen)).join(', ')}${value.length > 20 ? ', …' : ''}]`;
      const entries = Object.entries(value).slice(0, 20).map(([k, v]) => `${k}: ${stringifyArg(v, depth + 1, seen)}`);
      return `{${entries.join(', ')}${Object.keys(value).length > 20 ? ', …' : ''}}`;
    } catch { return '[Unserializable]'; }
  }
  return String(value);
}

/**
 * Lightweight ring-buffer collector for console output, uncaught errors,
 * unhandled promise rejections, and app breadcrumbs. Redacts common secrets.
 */
export function createDiagnosticsCollector({
  maxEntries = 250,
  captureConsole = true,
  captureErrors = true,
  redact = true,
  now = () => new Date().toISOString(),
  global: host = globalThis,
} = {}) {
  const limit = Math.max(1, Math.min(REPORT_LIMITS.logs, Number(maxEntries) || 250));
  const buffer = [];
  const originals = new Map();
  const redactedRules = new Set();
  let redactedCount = 0;
  let destroyed = false;

  function push(level, message, source = '') {
    if (destroyed) return;
    const normalizedLevel = REPORT_LOG_LEVELS.includes(level) ? level : 'log';
    let text = String(message ?? '');
    let src = String(source ?? '');
    if (redact) {
      const rText = redactSensitive(text);
      text = rText.text;
      if (rText.count) { redactedCount += rText.count; for (const rule of rText.rules) redactedRules.add(rule); }
      const rSrc = redactSensitive(src);
      src = rSrc.text;
      if (rSrc.count) { redactedCount += rSrc.count; for (const rule of rSrc.rules) redactedRules.add(rule); }
    }
    if (text.length > REPORT_LIMITS.logMessageChars) text = text.slice(0, REPORT_LIMITS.logMessageChars - 1) + '…';
    if (src.length > REPORT_LIMITS.logSourceChars) src = src.slice(0, REPORT_LIMITS.logSourceChars);
    const entry = { at: now(), level: normalizedLevel, message: text, ...(src ? { source: src } : {}) };
    buffer.push(entry);
    if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
  }

  if (captureConsole && host?.console) {
    for (const level of ['error', 'warn', 'info', 'log', 'debug']) {
      if (typeof host.console[level] !== 'function') continue;
      const orig = host.console[level];
      originals.set(level, orig);
      host.console[level] = (...args) => {
        try { push(level, args.map(a => stringifyArg(a)).join(' ')); } catch { /* never break caller console */ }
        return orig.apply(host.console, args);
      };
    }
  }

  const onError = event => {
    const msg = event?.error ? stringifyArg(event.error) : (event?.message ?? 'Uncaught error');
    const loc = event?.filename ? `${sanitizeUrl(event.filename) || event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}` : '';
    push('exception', msg, loc);
  };
  const onRejection = event => {
    push('rejection', stringifyArg(event?.reason ?? 'Unhandled promise rejection'));
  };

  if (captureErrors && typeof host?.addEventListener === 'function') {
    host.addEventListener('error', onError);
    host.addEventListener('unhandledrejection', onRejection);
  }

  return Object.freeze({
    record(level, message, source) { push(level, message, source); },
    breadcrumb(message, source) { push('breadcrumb', message, source); },
    entries({ levels = null, limit: take = null } = {}) {
      let list = buffer;
      if (Array.isArray(levels) && levels.length) list = list.filter(item => levels.includes(item.level));
      if (Number.isInteger(take) && take >= 0) list = list.slice(-take);
      return list.map(item => ({ ...item }));
    },
    count() { return buffer.length; },
    redactions() { return { count: redactedCount, applied: [...redactedRules].sort() }; },
    clear() { buffer.length = 0; redactedCount = 0; redactedRules.clear(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const [level, orig] of originals.entries()) {
        if (host?.console) host.console[level] = orig;
      }
      originals.clear();
      if (captureErrors && typeof host?.removeEventListener === 'function') {
        host.removeEventListener('error', onError);
        host.removeEventListener('unhandledrejection', onRejection);
      }
    },
  });
}

/** Collect app version metadata and browser/runtime environment details with sanitized URLs. */
export function collectEnvironment({
  config = {},
  appVersion = null,
  kitVersion = null,
  offlineStatus = null,
  href = globalThis.location?.href ?? '',
  document: doc = globalThis.document,
  window: win = globalThis.window,
  navigator: nav = globalThis.navigator,
} = {}) {
  const detectedKitVersion = kitVersion ?? (() => {
    try {
      const m = /fragment-kit-v([\w.-]+)/.exec(import.meta.url);
      return m ? m[1] : null;
    } catch { return null; }
  })();

  const app = {
    ...(config.slug ? { slug: config.slug } : {}),
    ...(config.name ? { name: config.name } : {}),
    ...(config.repo ? { repo: config.repo } : {}),
    ...(config.documentType ? { documentType: config.documentType } : {}),
    ...(appVersion ? { appVersion: String(appVersion) } : {}),
    ...(detectedKitVersion ? { kitVersion: String(detectedKitVersion) } : {}),
    ...(config.canonicalOrigin ? { canonicalOrigin: sanitizeUrl(config.canonicalOrigin) } : {}),
    ...(href ? { deployment: sanitizeUrl(href) } : {}),
  };

  let colorScheme = null;
  try {
    if (win?.matchMedia?.('(prefers-color-scheme: dark)').matches) colorScheme = 'dark';
    else if (win?.matchMedia?.('(prefers-color-scheme: light)').matches) colorScheme = 'light';
  } catch { /* ignore */ }

  let standalone = null;
  try {
    if (win?.matchMedia) standalone = Boolean(win.matchMedia('(display-mode: standalone)').matches || nav?.standalone);
  } catch { /* ignore */ }

  let timezone = null;
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* ignore */ }

  let serviceWorker = 'unsupported';
  if (nav && 'serviceWorker' in nav) {
    serviceWorker = nav.serviceWorker?.controller ? 'controlled' : 'supported';
  }

  const viewport = win && Number.isFinite(win.innerWidth) && Number.isFinite(win.innerHeight)
    ? { width: Math.round(win.innerWidth), height: Math.round(win.innerHeight), ...(Number.isFinite(win.devicePixelRatio) ? { dpr: Math.round(win.devicePixelRatio * 100) / 100 } : {}) }
    : undefined;

  const environment = {
    ...(nav?.userAgent ? { userAgent: String(nav.userAgent).slice(0, 512) } : {}),
    ...(nav?.platform ? { platform: String(nav.platform).slice(0, 120) } : {}),
    ...(nav?.language ? { language: String(nav.language).slice(0, 64) } : {}),
    ...(timezone ? { timezone } : {}),
    ...(viewport ? { viewport } : {}),
    ...(colorScheme ? { colorScheme } : {}),
    ...(typeof nav?.onLine === 'boolean' ? { online: nav.onLine } : {}),
    ...(typeof standalone === 'boolean' ? { standalone } : {}),
    serviceWorker,
    ...(typeof offlineStatus === 'boolean' ? { offlineReady: offlineStatus } : {}),
  };

  // Suppress unused warning when doc is provided by caller.
  void doc;
  return { app, environment };
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image encoding failed.')), mime, quality);
  });
}

async function decodeImageSource(blob, { createImageBitmap: decodeBitmap = globalThis.createImageBitmap, Image: Img = globalThis.Image, URL: Url = globalThis.URL } = {}) {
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
  maxBytes = 750 * 1024,
  mimeType = 'image/webp',
  document: doc = globalThis.document,
} = {}) {
  if (!blob || typeof blob.arrayBuffer !== 'function') throw new ReportError('capture', 'Expected an image file or blob.');
  if (blob.size > 20 * 1024 * 1024) throw new ReportError('too-large', 'Source image exceeds the 20 MiB input limit.');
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
          if (step.mime === 'image/jpeg') { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height); }
          ctx.drawImage(decoded.source, 0, 0, width, height);
          let encoded;
          try { encoded = await canvasToBlob(canvas, step.mime, step.q); } catch { continue; }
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
          const baseName = (name || blob.name || id).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || id;
          return { id, name: `${baseName}.${ext}`, mime: best.mime, width: best.width, height: best.height, ...(caption ? { caption } : {}), bytes: best.bytes, data: best.data };
        }
      } finally { decoded.close(); }
    }
  }

  // Headless / fallback path when canvas is unavailable (e.g., Node tests).
  if (!ALLOWED_IMAGE_MIMES.includes(inputMime)) throw new ReportError('unsupported', 'Image must be PNG, JPEG, or WebP.');
  const raw = new Uint8Array(await blob.arrayBuffer());
  if (raw.byteLength > limit) throw new ReportError('too-large', `Screenshot exceeds the ${limit} byte limit.`);
  const ext = inputMime === 'image/png' ? 'png' : inputMime === 'image/jpeg' ? 'jpg' : 'webp';
  const baseName = (name || blob.name || id).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || id;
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
      await new Promise(resolve => { video.onloadeddata = resolve; setTimeout(resolve, 400); });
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
