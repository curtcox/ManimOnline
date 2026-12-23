import { bytes as toBytes, bounded, MAX_BYTES } from '../core/bytes.js';
import { isCID } from '../core/cid.js';
import { ReportError, decodeBase64Bytes, formatReportMarkdown, normalizeReport, safeFileName } from './schema.js';
import { MIB } from '../core/limits.js';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data) {
  const arr = data instanceof Uint8Array ? data : toBytes(data);
  let crc = 0xffffffff;
  for (let i = 0; i < arr.length; i++) crc = CRC_TABLE[(crc ^ arr[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const time = ((date.getUTCHours() & 0x1f) << 11) | ((date.getUTCMinutes() & 0x3f) << 5) | ((date.getUTCSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getUTCMonth() + 1) & 0x0f) << 5) | (date.getUTCDate() & 0x1f);
  return { time, date: dosDate };
}

/**
 * Build a standard uncompressed (Store, method 0) PKZIP archive in pure JS.
 * Supports UTF-8 filenames (general-purpose bit 11) and validates total byte bounds.
 */
export function createZip(entries, { maxBytes = MAX_BYTES * 2, date = new Date() } = {}) {
  if (!Array.isArray(entries) || !entries.length) throw new ReportError('invalid', 'ZIP archive requires at least one file.');
  const { time, date: dosDate } = dosDateTime(date);
  const prepared = [];
  let offset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const cleanName = String(entry?.name ?? '').replace(/^\/+/, '').replace(/\.\.(?:\/|$)/g, '');
    if (!cleanName || cleanName.includes('\0')) throw new ReportError('invalid', 'Invalid ZIP entry file name.');
    const nameBytes = toBytes(cleanName);
    const dataBytes = entry.data instanceof Uint8Array ? entry.data : toBytes(String(entry.data ?? ''));
    const crc = crc32(dataBytes);
    const localHeaderSize = 30 + nameBytes.length;
    const centralHeaderSize = 46 + nameBytes.length;
    prepared.push({ nameBytes, dataBytes, crc, offset });
    offset += localHeaderSize + dataBytes.length;
    centralSize += centralHeaderSize;
    if (offset + centralSize + 22 > maxBytes) throw new ReportError('too-large', 'ZIP report archive exceeds the size limit.');
  }

  const totalSize = offset + centralSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true);     // Version needed (2.0)
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(pos + 8, 0, true);      // Method: Store
    view.setUint16(pos + 10, time, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.dataBytes.length, true);
    view.setUint32(pos + 22, item.dataBytes.length, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    out.set(item.dataBytes, pos);
    pos += item.dataBytes.length;
  }

  const centralOffset = pos;
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central directory header signature
    view.setUint16(pos + 4, 20, true);     // Version made by
    view.setUint16(pos + 6, 20, true);     // Version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(pos + 10, 0, true);     // Method: Store
    view.setUint16(pos + 12, time, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.dataBytes.length, true);
    view.setUint32(pos + 24, item.dataBytes.length, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, item.offset, true);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // End of central directory record
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralSize, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);
  return out;
}

function safeFileSegment(name, fallback) {
  const cleaned = safeFileName(name).replace(/^\.+/, '');
  return cleaned || fallback;
}

/** What a report's files are called, before the extension. */
export function reportBaseName(report, cid = null) {
  const slug = (report.app?.slug || 'app').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const kind = report.kind === 'feature' ? 'feature' : 'bug';
  const suffix = cid && isCID(cid) ? `-${cid.slice(0, 12)}` : '';
  return `${slug}-${kind}${suffix}.fk-report`;
}
export const reportZipFileName = (report, cid = null) => `${reportBaseName(report, cid)}.zip`;

/**
 * Package a normalized report into a ready-to-share unpacked ZIP archive containing
 * report.md, report.json, console.log, document.json, and decoded screenshots/*.
 */
export function buildReportZip(reportInput, { cid = null, contentBase, payload = null, maxBytes = MAX_BYTES } = {}) {
  const report = normalizeReport(reportInput, { maxBytes, redact: false });
  const jsonText = payload ?? bounded(JSON.stringify(report), maxBytes);
  const files = [];
  const screenshotPaths = [];

  files.push({ name: 'report.json', data: toBytes(jsonText) });
  for (let i = 0; i < report.screenshots.length; i++) {
    const shot = report.screenshots[i];
    const prefix = String(i + 1).padStart(2, '0');
    const rel = `screenshots/${prefix}-${safeFileSegment(shot.name, `${shot.id}.png`)}`;
    files.push({ name: rel, data: decodeBase64Bytes(shot.data) });
    screenshotPaths.push(rel);
  }
  if (report.logs.length) {
    const logText = report.logs.map(l => `${l.at} [${l.level.toUpperCase()}]${l.source ? ` [${l.source}]` : ''} ${l.message}`).join('\n') + '\n';
    files.push({ name: 'console.log', data: toBytes(logText) });
  }
  if (report.document?.included && report.document.envelope) {
    files.push({ name: 'document.json', data: toBytes(report.document.envelope) });
  }
  const markdown = formatReportMarkdown(report, { cid, contentBase, maxLogLines: report.logs.length || 40, screenshotPaths }) + '\n';
  files.unshift({ name: 'report.md', data: toBytes(markdown) });

  const bytes = createZip(files, { maxBytes: maxBytes * 2 + MIB, date: new Date(report.createdAt) });
  return Object.freeze({
    bytes,
    fileName: reportZipFileName(report, cid),
    files: Object.freeze(files.map(f => f.name)),
  });
}
