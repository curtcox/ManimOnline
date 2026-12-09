import { bytes as toBytes, bounded, text as decodeText, MAX_BYTES } from '../core/bytes.js';
import { computeCID, isCID } from '../core/cid.js';

export const REPORT_FORMAT = 'fragment-kit-report';
export const REPORT_VERSION = 1;
export const REPORT_KINDS = Object.freeze(['bug', 'feature']);
export const REPORT_LOG_LEVELS = Object.freeze(['error', 'warn', 'info', 'log', 'debug', 'exception', 'rejection', 'breadcrumb']);
export const ALLOWED_IMAGE_MIMES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);

export const REPORT_LIMITS = Object.freeze({
  titleChars: 200,
  summaryChars: 2000,
  notesChars: 64 * 1024,
  detailChars: 16 * 1024,
  logs: 500,
  logMessageChars: 4096,
  logSourceChars: 512,
  screenshots: 8,
  screenshotBytes: 1536 * 1024,
  captionChars: 500,
  qa: 20,
  qaChars: 4096,
  extraBytes: 128 * 1024,
  maxBytes: MAX_BYTES,
});

export class ReportError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ReportError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const SHOT_ID = /^[\w.-]{1,64}$/;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const invalid = message => new ReportError('invalid', `This report bundle is invalid: ${message}`);

// Redaction rules built dynamically where needed to avoid false positives in static secret scans.
const SECRET_RULES = Object.freeze([
  ['pem-private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED:PRIVATE_KEY]'],
  ['auth-header', /\b(authorization\s*[:=]\s*)(?:bearer|basic|token)\s+[^\s"',;]+/gi, '$1[REDACTED:AUTH]'],
  ['bearer-token', /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/g, '$1[REDACTED:TOKEN]'],
  ['provider-key', new RegExp('\\b(?:' + 'sk' + '-(?:proj-|or-v1-|ant-api\\d+-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\\b', 'g'), '[REDACTED:KEY]'],
  ['url-secret-param', /([?&#](?:access_token|id_token|refresh_token|api_?key|token|secret|password|passwd|auth|session|hashbin_publish|code)=)[^&#\s"'<>]+/gi, '$1[REDACTED]'],
]);

/** Redact common credentials, tokens, and secret URL parameters from text. */
export function redactSensitive(input) {
  const source = typeof input === 'string' ? input : String(input ?? '');
  let result = source, count = 0;
  const applied = new Set();
  for (const [name, pattern, replacement] of SECRET_RULES) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, (...args) => {
      count++;
      applied.add(name);
      if (typeof replacement === 'string' && replacement.includes('$1')) return args[1] + replacement.slice(2);
      return replacement;
    });
  }
  return { text: result, count, rules: [...applied] };
}

/** Strip credentials, query strings, and fragments from a URL for safe environment reporting. */
export function sanitizeUrl(input) {
  if (typeof input !== 'string' || !input.trim()) return '';
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return `${url.origin}${url.pathname}`;
  } catch { return ''; }
}

function cleanText(value, limit, { redact = false, tracker = null } = {}) {
  let str = typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : '';
  if (redact && str) {
    const r = redactSensitive(str);
    str = r.text;
    if (tracker && r.count) {
      tracker.count += r.count;
      for (const rule of r.rules) tracker.rules.add(rule);
    }
  }
  if (str.length > limit) str = str.slice(0, limit);
  return str;
}

function checkOnly(value, allowed, required, where) {
  if (!plain(value)) throw invalid(`${where} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !allowed.includes(key)) {
      throw invalid(`${where} has an unknown field (${key}).`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw invalid(`${where} is missing ${key}.`);
  }
}

function parseIso(value, where) {
  if (typeof value !== 'string' || !ISO.test(value) || Number.isNaN(Date.parse(value))) throw invalid(`${where} has an invalid timestamp.`);
  return new Date(Date.parse(value)).toISOString();
}

export function decodeBase64Bytes(base64, maxBytes = REPORT_LIMITS.screenshotBytes) {
  if (typeof base64 !== 'string' || !base64.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
    throw invalid('image data is not valid base64.');
  }
  const estimated = Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (estimated < 1 || estimated > maxBytes) throw new ReportError('too-large', `Screenshot exceeds the ${maxBytes} byte limit.`);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function encodeBase64Bytes(data) {
  const arr = data instanceof Uint8Array ? data : new Uint8Array(data);
  let binary = '';
  for (let i = 0; i < arr.length; i += 8192) binary += String.fromCharCode(...arr.subarray(i, i + 8192));
  return btoa(binary);
}

export function validateReportImage(shot, index = 0) {
  const where = `Screenshot ${index + 1}`;
  checkOnly(shot, ['id', 'name', 'mime', 'width', 'height', 'caption', 'bytes', 'data'], ['mime', 'data'], where);
  if (!ALLOWED_IMAGE_MIMES.includes(shot.mime)) throw invalid(`${where} uses an unsupported image type.`);
  const raw = decodeBase64Bytes(shot.data, REPORT_LIMITS.screenshotBytes);
  if (shot.bytes !== undefined && shot.bytes !== raw.byteLength) throw invalid(`${where} byte size does not match its data.`);
  const id = shot.id ? String(shot.id) : `shot-${index + 1}`;
  if (!SHOT_ID.test(id)) throw invalid(`${where} has an invalid id.`);
  const ext = shot.mime === 'image/png' ? 'png' : shot.mime === 'image/jpeg' ? 'jpg' : 'webp';
  const name = typeof shot.name === 'string' && shot.name.trim()
    ? shot.name.trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
    : `${id}.${ext}`;
  const width = Number.isInteger(shot.width) && shot.width > 0 && shot.width <= 16384 ? shot.width : null;
  const height = Number.isInteger(shot.height) && shot.height > 0 && shot.height <= 16384 ? shot.height : null;
  const caption = typeof shot.caption === 'string' ? shot.caption.trim().slice(0, REPORT_LIMITS.captionChars) : '';
  return { id, name, mime: shot.mime, ...(width ? { width } : {}), ...(height ? { height } : {}), ...(caption ? { caption } : {}), bytes: raw.byteLength, data: shot.data };
}

function cloneSafeJson(value, maxBytes, tracker, redact) {
  if (value === undefined || value === null) return undefined;
  let serialized;
  try {
    serialized = JSON.stringify(value, (k, v) => {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
      if (typeof v === 'string' && redact) {
        const r = redactSensitive(v);
        if (tracker && r.count) {
          tracker.count += r.count;
          for (const rule of r.rules) tracker.rules.add(rule);
        }
        return r.text;
      }
      return v;
    });
  } catch { throw invalid('extra diagnostics must be JSON-serializable.'); }
  if (serialized === undefined) return undefined;
  bounded(serialized, maxBytes);
  return JSON.parse(serialized);
}

/** Normalize an app-constructed draft or report object into the canonical v1 report bundle shape. */
export function normalizeReport(input, { maxBytes = REPORT_LIMITS.maxBytes, redact = true } = {}) {
  if (!plain(input)) throw invalid('report must be an object.');
  const kind = REPORT_KINDS.includes(input.kind) ? input.kind : 'bug';
  const tracker = { count: 0, rules: new Set() };
  if (plain(input.redactions)) {
    if (Number.isInteger(input.redactions.count) && input.redactions.count > 0) tracker.count += input.redactions.count;
    if (Array.isArray(input.redactions.applied)) for (const r of input.redactions.applied) if (typeof r === 'string' && r.length <= 64) tracker.rules.add(r);
  }
  const createdAt = input.createdAt && ISO.test(input.createdAt) && !Number.isNaN(Date.parse(input.createdAt))
    ? new Date(Date.parse(input.createdAt)).toISOString()
    : new Date().toISOString();
  const title = cleanText(input.title ?? '', REPORT_LIMITS.titleChars, { redact, tracker }).trim();
  const summary = cleanText(input.summary ?? '', REPORT_LIMITS.summaryChars, { redact, tracker }).trim();
  const notes = cleanText(input.notes ?? '', REPORT_LIMITS.notesChars, { redact, tracker }).trim();

  const detailsIn = plain(input.details) ? input.details : {};
  const details = {};
  for (const field of ['stepsToReproduce', 'expected', 'actual', 'useCase', 'acceptanceCriteria']) {
    const val = cleanText(detailsIn[field] ?? '', REPORT_LIMITS.detailChars, { redact, tracker }).trim();
    if (val) details[field] = val;
  }

  const appIn = plain(input.app) ? input.app : {};
  const app = {};
  if (typeof appIn.slug === 'string' && SLUG.test(appIn.slug)) app.slug = appIn.slug;
  if (typeof appIn.name === 'string' && appIn.name.trim()) app.name = appIn.name.trim().slice(0, 120);
  if (typeof appIn.repo === 'string' && REPO.test(appIn.repo)) app.repo = appIn.repo;
  if (typeof appIn.documentType === 'string' && appIn.documentType.trim()) app.documentType = appIn.documentType.trim().slice(0, 64);
  if (typeof appIn.appVersion === 'string' && appIn.appVersion.trim()) app.appVersion = appIn.appVersion.trim().slice(0, 120);
  if (typeof appIn.kitVersion === 'string' && appIn.kitVersion.trim()) app.kitVersion = appIn.kitVersion.trim().slice(0, 64);
  const canonical = sanitizeUrl(appIn.canonicalOrigin);
  if (canonical) app.canonicalOrigin = canonical;
  const deployment = sanitizeUrl(appIn.deployment);
  if (deployment) app.deployment = deployment;

  const envIn = plain(input.environment) ? input.environment : {};
  const environment = {};
  for (const [k, limit] of [['userAgent', 512], ['platform', 120], ['language', 64], ['timezone', 80], ['colorScheme', 16], ['serviceWorker', 32]]) {
    if (typeof envIn[k] === 'string' && envIn[k].trim()) environment[k] = envIn[k].trim().slice(0, limit);
  }
  for (const k of ['online', 'standalone', 'offlineReady']) {
    if (typeof envIn[k] === 'boolean') environment[k] = envIn[k];
  }
  if (plain(envIn.viewport)) {
    const vp = {};
    for (const k of ['width', 'height']) if (Number.isInteger(envIn.viewport[k]) && envIn.viewport[k] >= 0 && envIn.viewport[k] <= 32768) vp[k] = envIn.viewport[k];
    if (typeof envIn.viewport.dpr === 'number' && Number.isFinite(envIn.viewport.dpr) && envIn.viewport.dpr > 0 && envIn.viewport.dpr <= 16) vp.dpr = Math.round(envIn.viewport.dpr * 100) / 100;
    if (Object.keys(vp).length) environment.viewport = vp;
  }

  let documentBlock = { included: false };
  if (plain(input.document) && input.document.included) {
    documentBlock = { included: true };
    if (typeof input.document.cid === 'string' && isCID(input.document.cid)) documentBlock.cid = input.document.cid;
    if (typeof input.document.envelope === 'string') {
      const envText = cleanText(input.document.envelope, maxBytes, { redact, tracker });
      documentBlock.envelope = envText;
      documentBlock.bytes = toBytes(envText).byteLength;
    }
    if (typeof input.document.url === 'string' && input.document.url.trim()) {
      const cleanedUrl = cleanText(input.document.url.trim(), 8192, { redact, tracker });
      documentBlock.url = cleanedUrl;
    }
  }

  const logsIn = Array.isArray(input.logs) ? input.logs : [];
  const logs = [];
  for (const item of logsIn.slice(-REPORT_LIMITS.logs)) {
    if (!plain(item)) continue;
    const level = REPORT_LOG_LEVELS.includes(item.level) ? item.level : 'log';
    const message = cleanText(item.message ?? '', REPORT_LIMITS.logMessageChars, { redact, tracker });
    const entry = {
      at: item.at && ISO.test(item.at) && !Number.isNaN(Date.parse(item.at)) ? new Date(Date.parse(item.at)).toISOString() : createdAt,
      level,
      message,
    };
    const source = cleanText(item.source ?? '', REPORT_LIMITS.logSourceChars, { redact, tracker }).trim();
    if (source) entry.source = source;
    logs.push(entry);
  }

  const shotsIn = Array.isArray(input.screenshots) ? input.screenshots : [];
  if (shotsIn.length > REPORT_LIMITS.screenshots) throw new ReportError('too-large', `At most ${REPORT_LIMITS.screenshots} screenshots can be attached.`);
  const screenshots = shotsIn.map((shot, i) => {
    const validated = validateReportImage(shot, i);
    if (validated.caption) validated.caption = cleanText(validated.caption, REPORT_LIMITS.captionChars, { redact, tracker }).trim();
    return validated;
  });

  const qaIn = Array.isArray(input.qa) ? input.qa : [];
  const qa = [];
  for (const pair of qaIn.slice(0, REPORT_LIMITS.qa)) {
    if (!plain(pair)) continue;
    const question = cleanText(pair.question ?? '', REPORT_LIMITS.qaChars, { redact, tracker }).trim();
    const answer = cleanText(pair.answer ?? '', REPORT_LIMITS.qaChars, { redact, tracker }).trim();
    if (question && answer) qa.push({ question, answer });
  }

  const extra = input.extra !== undefined ? cloneSafeJson(input.extra, REPORT_LIMITS.extraBytes, tracker, redact) : undefined;

  const report = {
    format: REPORT_FORMAT,
    version: REPORT_VERSION,
    kind,
    createdAt,
    title,
    ...(summary ? { summary } : {}),
    notes,
    ...(Object.keys(details).length ? { details } : {}),
    app,
    environment,
    document: documentBlock,
    logs,
    screenshots,
    ...(qa.length ? { qa } : {}),
    ...(extra !== undefined ? { extra } : {}),
    ...(tracker.count > 0 ? { redactions: { count: tracker.count, applied: [...tracker.rules].sort() } } : {}),
  };

  try { bounded(JSON.stringify(report), maxBytes); }
  catch { throw new ReportError('too-large', `Report exceeds the ${maxBytes === MAX_BYTES ? '5 MiB' : maxBytes + ' byte'} limit.`, { breakdown: reportSizeBreakdown(report) }); }

  return report;
}

/** Strictly parse and validate an untrusted JSON string or Uint8Array report bundle. */
export function parseReportBundle(input, { maxBytes = REPORT_LIMITS.maxBytes } = {}) {
  const payload = typeof input === 'string' ? input : decodeText(bounded(input, maxBytes));
  try { bounded(payload, maxBytes); }
  catch { throw new ReportError('too-large', `Report bundles can be at most ${maxBytes} bytes.`); }
  let value;
  try { value = JSON.parse(payload); } catch { throw invalid('it is not JSON.'); }
  if (!plain(value)) throw invalid('root must be an object.');
  if (value.format !== REPORT_FORMAT) throw new ReportError('invalid', 'This is not a Fragment Kit report bundle.');
  if (value.version !== REPORT_VERSION) throw new ReportError('invalid', 'This report bundle uses an unsupported version.');
  checkOnly(
    value,
    ['format', 'version', 'kind', 'createdAt', 'title', 'summary', 'notes', 'details', 'app', 'environment', 'document', 'logs', 'screenshots', 'qa', 'extra', 'redactions'],
    ['format', 'version', 'kind', 'createdAt', 'title', 'notes', 'app', 'environment', 'document', 'logs', 'screenshots'],
    'The report'
  );
  if (!REPORT_KINDS.includes(value.kind)) throw invalid('unknown report kind.');
  parseIso(value.createdAt, 'The report');
  if (typeof value.title !== 'string' || value.title.length > REPORT_LIMITS.titleChars) throw invalid('invalid title.');
  if (value.summary !== undefined && (typeof value.summary !== 'string' || value.summary.length > REPORT_LIMITS.summaryChars)) throw invalid('invalid summary.');
  if (typeof value.notes !== 'string' || value.notes.length > REPORT_LIMITS.notesChars) throw invalid('invalid notes.');
  if (value.details !== undefined) {
    checkOnly(value.details, ['stepsToReproduce', 'expected', 'actual', 'useCase', 'acceptanceCriteria'], [], 'details');
    for (const v of Object.values(value.details)) if (typeof v !== 'string' || v.length > REPORT_LIMITS.detailChars) throw invalid('invalid detail field.');
  }
  checkOnly(value.app, ['slug', 'name', 'repo', 'documentType', 'appVersion', 'kitVersion', 'canonicalOrigin', 'deployment'], [], 'app');
  if (value.app.slug !== undefined && (typeof value.app.slug !== 'string' || !SLUG.test(value.app.slug))) throw invalid('malformed app slug.');
  if (value.app.repo !== undefined && (typeof value.app.repo !== 'string' || !REPO.test(value.app.repo))) throw invalid('malformed app repo.');
  checkOnly(value.environment, ['userAgent', 'platform', 'language', 'timezone', 'colorScheme', 'serviceWorker', 'online', 'standalone', 'offlineReady', 'viewport'], [], 'environment');
  if (value.environment.viewport !== undefined) checkOnly(value.environment.viewport, ['width', 'height', 'dpr'], [], 'viewport');
  checkOnly(value.document, ['included', 'cid', 'envelope', 'url', 'bytes'], ['included'], 'document');
  if (typeof value.document.included !== 'boolean') throw invalid('document.included must be boolean.');
  if (value.document.cid !== undefined && !isCID(value.document.cid)) throw invalid('document.cid is not a valid CID.');
  if (value.document.envelope !== undefined && typeof value.document.envelope !== 'string') throw invalid('document.envelope must be text.');
  if (!Array.isArray(value.logs) || value.logs.length > REPORT_LIMITS.logs) throw invalid(`at most ${REPORT_LIMITS.logs} log entries are allowed.`);
  for (let i = 0; i < value.logs.length; i++) {
    const entry = value.logs[i];
    checkOnly(entry, ['at', 'level', 'message', 'source'], ['at', 'level', 'message'], `Log entry ${i + 1}`);
    parseIso(entry.at, `Log entry ${i + 1}`);
    if (!REPORT_LOG_LEVELS.includes(entry.level)) throw invalid(`Log entry ${i + 1} has an unknown level.`);
    if (typeof entry.message !== 'string' || entry.message.length > REPORT_LIMITS.logMessageChars) throw invalid(`Log entry ${i + 1} message is invalid.`);
    if (entry.source !== undefined && (typeof entry.source !== 'string' || entry.source.length > REPORT_LIMITS.logSourceChars)) throw invalid(`Log entry ${i + 1} source is invalid.`);
  }
  if (!Array.isArray(value.screenshots) || value.screenshots.length > REPORT_LIMITS.screenshots) throw invalid(`at most ${REPORT_LIMITS.screenshots} screenshots are allowed.`);
  value.screenshots.forEach((shot, i) => validateReportImage(shot, i));
  if (value.qa !== undefined) {
    if (!Array.isArray(value.qa) || value.qa.length > REPORT_LIMITS.qa) throw invalid('invalid Q&A list.');
    for (let i = 0; i < value.qa.length; i++) {
      checkOnly(value.qa[i], ['question', 'answer'], ['question', 'answer'], `Q&A ${i + 1}`);
      if (typeof value.qa[i].question !== 'string' || typeof value.qa[i].answer !== 'string') throw invalid(`Q&A ${i + 1} must be text.`);
    }
  }
  if (value.redactions !== undefined) {
    checkOnly(value.redactions, ['count', 'applied'], ['count', 'applied'], 'redactions');
    if (!Number.isInteger(value.redactions.count) || value.redactions.count < 0 || !Array.isArray(value.redactions.applied)) throw invalid('malformed redactions.');
  }
  return normalizeReport(value, { maxBytes, redact: false });
}

/** Serialize a normalized report bundle and compute its exact 256t CID. */
export async function serializeReport(input, { maxBytes = REPORT_LIMITS.maxBytes, omitScreenshots = false, redact = true } = {}) {
  const base = omitScreenshots ? { ...input, screenshots: [] } : input;
  const report = normalizeReport(base, { maxBytes, redact });
  const payload = bounded(JSON.stringify(report), maxBytes);
  const rawBytes = toBytes(payload);
  const cid = await computeCID(rawBytes);
  return Object.freeze({ payload, bytes: rawBytes.byteLength, cid, report });
}

/** Report UTF-8 byte breakdown across sections so users and AI can prune intelligently. */
export function reportSizeBreakdown(report) {
  const sizeOf = value => value === undefined ? 0 : toBytes(JSON.stringify(value)).byteLength;
  const screenshots = (report.screenshots ?? []).map(s => ({ id: s.id, name: s.name, bytes: sizeOf(s), imageBytes: s.bytes ?? 0 }));
  const sections = {
    metadata: sizeOf({ format: report.format, version: report.version, kind: report.kind, createdAt: report.createdAt, app: report.app, environment: report.environment, redactions: report.redactions }),
    notes: sizeOf({ title: report.title, summary: report.summary, notes: report.notes, details: report.details }),
    document: sizeOf(report.document),
    logs: sizeOf(report.logs),
    screenshots: sizeOf(report.screenshots),
    qa: sizeOf(report.qa),
    extra: sizeOf(report.extra),
  };
  return { total: sizeOf(report), sections, screenshots };
}

/** Format a human- and agent-readable Markdown summary of a report bundle. */
export function formatReportMarkdown(report, { cid = null, maxLogLines = 40, screenshotPaths = null } = {}) {
  const kindLabel = report.kind === 'feature' ? 'Feature Request' : 'Bug Report';
  const lines = [];
  lines.push(`# [${kindLabel}] ${report.title || 'Untitled report'}`);
  lines.push('');
  if (cid && isCID(cid)) {
    lines.push(`- **256t Report Bundle:** https://256t.us/${cid}`);
    lines.push(`- **CID:** \`${cid}\``);
  }
  lines.push(`- **Type:** ${report.kind}`);
  lines.push(`- **Created:** ${report.createdAt}`);
  if (report.app?.name || report.app?.slug) {
    const appParts = [report.app.name || report.app.slug];
    if (report.app.appVersion) appParts.push(`app ${report.app.appVersion}`);
    if (report.app.kitVersion) appParts.push(`fragment-kit ${report.app.kitVersion}`);
    lines.push(`- **App:** ${appParts.join(' · ')}`);
  }
  if (report.app?.deployment) lines.push(`- **Deployment:** ${report.app.deployment}`);
  if (report.document?.included) {
    lines.push(`- **Document:** included (${report.document.bytes ?? 0} bytes${report.document.cid ? `, CID \`${report.document.cid}\`` : ''})`);
  }
  if (report.screenshots?.length) lines.push(`- **Screenshots:** ${report.screenshots.length}`);
  if (report.logs?.length) lines.push(`- **Console/Error logs:** ${report.logs.length} entries`);
  if (report.redactions?.count) lines.push(`- **Auto-redactions:** ${report.redactions.count} (${report.redactions.applied.join(', ')})`);

  if (report.summary) {
    lines.push('', '## Summary', '', report.summary);
  }
  if (report.notes) {
    lines.push('', '## Notes', '', report.notes);
  }
  if (report.details && Object.keys(report.details).length) {
    lines.push('', '## Details');
    const labels = {
      stepsToReproduce: 'Steps to reproduce',
      expected: 'Expected behavior',
      actual: 'Actual behavior',
      useCase: 'Use case',
      acceptanceCriteria: 'Acceptance criteria',
    };
    for (const [k, label] of Object.entries(labels)) {
      if (report.details[k]) lines.push('', `### ${label}`, '', report.details[k]);
    }
  }
  if (report.qa?.length) {
    lines.push('', '## Clarifying Q&A');
    for (const { question, answer } of report.qa) {
      lines.push('', `**Q:** ${question}`, `**A:** ${answer}`);
    }
  }
  if (report.environment && Object.keys(report.environment).length) {
    lines.push('', '## Environment', '');
    const env = report.environment;
    if (env.userAgent) lines.push(`- User-Agent: \`${env.userAgent}\``);
    if (env.platform) lines.push(`- Platform: ${env.platform}`);
    if (env.viewport) lines.push(`- Viewport: ${env.viewport.width ?? '?'}×${env.viewport.height ?? '?'} (dpr ${env.viewport.dpr ?? '?'})`);
    if (env.colorScheme) lines.push(`- Color scheme: ${env.colorScheme}`);
    if (env.language) lines.push(`- Language: ${env.language}`);
    if (env.timezone) lines.push(`- Timezone: ${env.timezone}`);
    if (typeof env.online === 'boolean') lines.push(`- Online: ${env.online}`);
    if (typeof env.standalone === 'boolean') lines.push(`- Standalone PWA: ${env.standalone}`);
    if (env.serviceWorker) lines.push(`- Service worker: ${env.serviceWorker}`);
    if (typeof env.offlineReady === 'boolean') lines.push(`- Offline ready: ${env.offlineReady}`);
  }
  if (report.screenshots?.length) {
    lines.push('', '## Screenshots', '');
    report.screenshots.forEach((shot, i) => {
      const dims = shot.width && shot.height ? ` (${shot.width}×${shot.height}, ${shot.bytes} B)` : ` (${shot.bytes} B)`;
      const caption = shot.caption ? ` — ${shot.caption}` : '';
      if (screenshotPaths?.[i]) {
        lines.push(`![${shot.caption || shot.name}](${screenshotPaths[i]})`);
        lines.push(`*${shot.name}${dims}${caption}*`, '');
      } else {
        lines.push(`- ${shot.name}${dims}${caption}`);
      }
    });
  }
  if (report.logs?.length) {
    const shown = report.logs.slice(-maxLogLines);
    lines.push('', `## Console & Error Logs (${shown.length} of ${report.logs.length})`, '', '```text');
    for (const entry of shown) {
      const src = entry.source ? ` [${entry.source}]` : '';
      lines.push(`${entry.at} [${entry.level.toUpperCase()}]${src} ${entry.message}`);
    }
    lines.push('```');
  }
  if (report.extra !== undefined) {
    lines.push('', '## App Diagnostics', '', '```json', JSON.stringify(report.extra, null, 2), '```');
  }
  return lines.join('\n');
}
