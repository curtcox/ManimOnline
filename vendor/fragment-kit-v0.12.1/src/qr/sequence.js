import { bytes as toBytes, bounded, encode64, decode64, text as decodeText, MAX_BYTES } from '../core/bytes.js';
import { computeCID, cidLength, isCID, verify } from '../core/cid.js';
import { encodeQr } from './encode.js';

export const QR_SEQUENCE_PREFIX = 'FKQR1';
export const MAX_QR_FRAMES = 500;
export const QR_SEQUENCE_PRESETS = Object.freeze({
  easy: Object.freeze({ label: 'Easy to scan', maxChunkChars: 260, ecc: 'M' }),
  balanced: Object.freeze({ label: 'Balanced', maxChunkChars: 520, ecc: 'M' }),
  dense: Object.freeze({ label: 'Dense (fewer frames)', maxChunkChars: 860, ecc: 'M' }),
});

async function streamTransform(input, stream, maxBytes) {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(input).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`QR sequence exceeds the ${maxBytes} byte limit.`);
      }
      chunks.push(value);
    }
    await writePromise;
  } catch (error) {
    writePromise.catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function deflateBytes(input, maxBytes) {
  if (typeof globalThis.CompressionStream !== 'function') return null;
  try {
    return await streamTransform(input, new globalThis.CompressionStream('deflate-raw'), maxBytes);
  } catch { return null; }
}

async function inflateBytes(input, maxBytes) {
  if (typeof globalThis.DecompressionStream !== 'function') throw new Error('This browser cannot decompress QR sequences.');
  try {
    return await streamTransform(input, new globalThis.DecompressionStream('deflate-raw'), maxBytes);
  } catch (error) {
    if (error?.message?.includes('byte limit')) throw error;
    throw new Error('QR sequence data could not be decompressed.');
  }
}

/**
 * Parse a single FKQR1 frame:
 *   FKQR1:<cid>:<index>/<total>:<encoding>:<chunkBase64Url>
 */
export function parseQrFrame(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed.startsWith(`${QR_SEQUENCE_PREFIX}:`)) return null;
  const parts = trimmed.split(':');
  if (parts.length !== 5 || parts[0] !== QR_SEQUENCE_PREFIX) return null;
  const [, cidValue, fraction, encoding, data] = parts;
  if (!isCID(cidValue)) return null;
  const match = /^([1-9]\d{0,3})\/([1-9]\d{0,3})$/.exec(fraction);
  if (!match) return null;
  const index = Number(match[1]), total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || total > MAX_QR_FRAMES || index < 1 || index > total) return null;
  if (encoding !== 'z' && encoding !== 'u') return null;
  if (!data || !/^[\w-]+$/.test(data)) return null;
  return Object.freeze({ version: 1, cid: cidValue, index, total, encoding, data });
}

/**
 * Encode arbitrary bounded bytes or UTF-8 text into a CID-verified sequence of QR frames.
 */
export async function encodeQrSequence(input, { preset = 'balanced', maxChunkChars, ecc, compress = true, maxBytes = MAX_BYTES } = {}) {
  const raw = typeof input === 'string' ? toBytes(bounded(input, maxBytes)) : bounded(input instanceof Uint8Array ? input : new Uint8Array(input), maxBytes);
  const presetSpec = QR_SEQUENCE_PRESETS[preset] ?? QR_SEQUENCE_PRESETS.balanced;
  const chunkLimit = maxChunkChars ?? presetSpec.maxChunkChars;
  const eccLevel = ecc ?? presetSpec.ecc;
  if (!Number.isInteger(chunkLimit) || chunkLimit < 32 || chunkLimit > 2400) throw new Error('Invalid QR sequence chunk size.');
  if (!['L', 'M', 'Q', 'H'].includes(eccLevel)) throw new Error('Invalid QR error correction level.');

  const cidValue = await computeCID(raw);
  let body = raw, encoding = 'u';
  if (compress && raw.byteLength > 0) {
    const compressed = await deflateBytes(raw, raw.byteLength + 1024);
    if (compressed && compressed.byteLength < raw.byteLength) {
      body = compressed;
      encoding = 'z';
    }
  }
  const encoded = encode64(body);
  // Empty payloads still produce 1 frame (with a single empty-safe marker? No: raw empty has encoded === '').
  // To keep every frame non-empty, use base64url of deflate(empty) or reject empty? Empty byte array compresses to 2
  // bytes, or for raw 0-byte we use 'z' with 2-byte empty deflate [3,0].
  let payloadText = encoded;
  if (!payloadText) {
    encoding = 'z';
    payloadText = encode64(new Uint8Array([3, 0]));
  }
  const total = Math.ceil(payloadText.length / chunkLimit);
  if (total > MAX_QR_FRAMES) {
    throw new Error(`Payload requires ${total} QR frames (maximum ${MAX_QR_FRAMES}). Omit screenshots, prune logs, or export via HashBin / file instead.`);
  }
  const frames = [];
  for (let i = 0; i < total; i++) {
    const chunk = payloadText.slice(i * chunkLimit, (i + 1) * chunkLimit);
    frames.push(`${QR_SEQUENCE_PREFIX}:${cidValue}:${i + 1}/${total}:${encoding}:${chunk}`);
  }
  // Verify the first (largest) frame can actually be encoded at the requested ECC.
  const firstQr = encodeQr(frames[0], { ecc: eccLevel });
  if (!firstQr) throw new Error('QR frame exceeds QR code capacity for this chunk size and ECC level.');
  const cache = new Map([[0, firstQr]]);
  return Object.freeze({
    version: 1,
    cid: cidValue,
    bytes: raw.byteLength,
    encodedBytes: body.byteLength,
    encoding,
    ecc: eccLevel,
    preset: QR_SEQUENCE_PRESETS[preset] ? preset : 'custom',
    total,
    frames: Object.freeze(frames),
    frameAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= total) throw new RangeError('Frame index out of range.');
      return frames[index];
    },
    qrAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= total) throw new RangeError('Frame index out of range.');
      if (!cache.has(index)) {
        const qr = encodeQr(frames[index], { ecc: eccLevel });
        if (!qr) throw new Error(`QR frame ${index + 1} exceeds QR code capacity.`);
        cache.set(index, qr);
      }
      return cache.get(index);
    },
  });
}

/**
 * Stateful collector that reassembles frames in any order, enforces byte limits
 * before decoding, and verifies the 256t CID on completion.
 */
export function createQrSequenceReceiver({ maxBytes = MAX_BYTES } = {}) {
  let activeCid = null, expectedTotal = 0, expectedEncoding = null, expectedBytes = 0;
  const parts = new Map();

  function status(extra = {}) {
    const missing = [];
    for (let i = 1; i <= expectedTotal; i++) if (!parts.has(i)) missing.push(i);
    const received = parts.size;
    return Object.freeze({
      cid: activeCid,
      received,
      total: expectedTotal,
      missing,
      complete: expectedTotal > 0 && received === expectedTotal,
      progress: expectedTotal > 0 ? received / expectedTotal : 0,
      ...extra,
    });
  }

  function add(input) {
    const frame = typeof input === 'string' ? parseQrFrame(input) : input;
    if (!frame || !isCID(frame.cid)) return status({ accepted: false, duplicate: false, mismatch: false, reason: 'Not a valid QR sequence frame.' });
    const declaredLength = cidLength(frame.cid);
    if (declaredLength > maxBytes) {
      return status({ accepted: false, duplicate: false, mismatch: false, reason: `QR sequence exceeds the ${maxBytes} byte limit.` });
    }
    if (activeCid === null) {
      activeCid = frame.cid;
      expectedTotal = frame.total;
      expectedEncoding = frame.encoding;
      expectedBytes = declaredLength;
    } else if (frame.cid !== activeCid || frame.total !== expectedTotal || frame.encoding !== expectedEncoding) {
      return status({
        accepted: false, duplicate: false, mismatch: true,
        reason: 'Scanned frame belongs to a different QR sequence. Reset first to scan a new one.',
      });
    }
    if (parts.has(frame.index)) {
      if (parts.get(frame.index) !== frame.data) {
        return status({ accepted: false, duplicate: false, mismatch: true, reason: `Conflicting data for frame ${frame.index}.` });
      }
      return status({ accepted: false, duplicate: true, mismatch: false, frame });
    }
    // Bound accumulated encoded characters before storing.
    const maxEncodedChars = Math.ceil((Math.max(expectedBytes, 64) + 1024) * 4 / 3) + 64;
    let storedChars = frame.data.length;
    for (const existing of parts.values()) storedChars += existing.length;
    if (storedChars > maxEncodedChars) {
      return status({ accepted: false, duplicate: false, mismatch: false, reason: 'QR sequence frames exceed expected payload size.' });
    }
    parts.set(frame.index, frame.data);
    return status({ accepted: true, duplicate: false, mismatch: false, frame });
  }

  async function assemble() {
    if (!activeCid || parts.size !== expectedTotal) {
      throw new Error(`QR sequence is incomplete (${parts.size} of ${expectedTotal} frames received).`);
    }
    let joined = '';
    for (let i = 1; i <= expectedTotal; i++) joined += parts.get(i);
    const maxDecodedRaw = Math.min(maxBytes, expectedBytes + 1024);
    const decoded = decode64(joined, maxDecodedRaw);
    const raw = expectedEncoding === 'z' ? await inflateBytes(decoded, Math.min(maxBytes, expectedBytes)) : decoded;
    if (raw.byteLength !== expectedBytes) throw new Error('QR sequence byte length does not match its CID.');
    await verify(activeCid, raw);
    let text = null;
    try {
      text = decodeText(raw);
    } catch { /* Binary payloads leave text as null. */ }
    return Object.freeze({ cid: activeCid, bytes: raw, text, total: expectedTotal });
  }

  function reset() {
    activeCid = null;
    expectedTotal = 0;
    expectedEncoding = null;
    expectedBytes = 0;
    parts.clear();
  }

  return Object.freeze({ add, assemble, reset, status: () => status() });
}
