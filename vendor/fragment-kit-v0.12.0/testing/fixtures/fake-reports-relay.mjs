import { webcrypto } from 'node:crypto';

const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const { subtle } = webcrypto;
const bytes = text => Buffer.from(text, 'base64url');

/** Opens a report as its owner would: a compact JWE, ECDH-ES with A256GCM (RFC 7518 §4.6). */
async function openSealed(privateKey, sealed) {
  const [header, , iv, body, tag] = sealed.split('.'), { epk } = JSON.parse(bytes(header));
  const shared = await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('jwk', epk, CURVE, false, []) }, privateKey, 256);
  const number = value => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
  const alg = Buffer.from('A256GCM');
  const hash = await subtle.digest('SHA-256', Buffer.concat([number(1), Buffer.from(shared), number(alg.length), alg, number(0), number(0), number(256)]));
  const key = await subtle.importKey('raw', hash, 'AES-GCM', false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: Buffer.from(header) }, key, Buffer.concat([bytes(body), bytes(tag)]));
  return Buffer.from(plain).toString();
}

/** A stand-in for subetha.us that takes reports for one topic. `reports` holds each one opened, as sent. */
export async function fakeReportsRelay(context) {
  const pair = await subtle.generateKey(CURVE, true, ['deriveBits']), { kty, crv, x, y } = await subtle.exportKey('jwk', pair.publicKey);
  const topic = '@example/app-reports', reports = [], requests = [];
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' };
  await context.route('https://subetha.us/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    requests.push(request.url());
    const { id, sealed, topic: sentTo } = request.postDataJSON();
    reports.push({ topic: sentTo, headers: request.headers(), text: await openSealed(pair.privateKey, sealed) });
    return route.fulfill({ status: 201, headers, json: { id, expires: Math.floor(Date.now() / 1000) + 30 * 86400 } });
  });
  return { settings: { topic, key: { kty, crv, x, y } }, reports, requests };
}
