import { BASE64URL_32, checkShape, deepFreeze, exactURL, isInteger, isPlainText } from './validate.js';

const RELAY = 'https://subetha.us';
const TOPIC = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}$/;
const coordinate = {
  required: true, test: value => typeof value === 'string' && BASE64URL_32.test(value), says: 'must be a P-256 coordinate (43 base64url characters)',
};
// Only these fields: a private key pasted here by mistake has `d`, and is refused.
const KEY = {
  kty: { required: true, test: value => value === 'EC', says: 'must be "EC"' },
  crv: { required: true, test: value => value === 'P-256', says: 'must be "P-256"' },
  x: coordinate, y: coordinate,
};
const SETTINGS = {
  topic: { required: true, test: value => typeof value === 'string' && TOPIC.test(value), says: 'must be a SubEtha topic such as @you/app-reports' },
  key: { required: true },
  deployments: {
    required: true,
    test: value => Array.isArray(value) && value.length > 0 && value.every(base => exactURL(base)),
    says: 'must list where this app is served, as exact HTTPS URLs ending in / (HTTP only on loopback)',
  },
  relay: { test: value => Boolean(exactURL(value, { origin: true })), says: 'must be an exact HTTPS origin' },
  days: { test: value => isInteger(value, 1, 90), says: 'must be 1 to 90' },
  readers: { test: value => isPlainText(value, 1, 200), says: 'must be 1 to 200 plain-text characters' },
};
function fail(detail) {
  throw new Error(`Invalid problem report configuration: ${detail}.`);
}

/**
 * `feedback.problemReports`: the app owner's SubEtha topic and public key, and the addresses they are for.
 * A copy of the app served anywhere else has no problem reports, so a fork's never reach the first owner.
 */
export function validateProblemReports(settings) {
  checkShape(settings, SETTINGS, 'problemReports', fail);
  checkShape(settings.key, KEY, 'problemReports.key', fail);
  return deepFreeze({ ...structuredClone(settings), relay: new URL(settings.relay ?? RELAY).origin, days: settings.days ?? 30 });
}
