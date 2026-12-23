import { MAX_BYTES } from './bytes.js';
import { validateSelfHostedConfig } from './self-hosted.js';
import { validateProblemReports } from './problem-reports.js';
import { registerConfig } from './runtime-context.js';
import { validateAppsConfig } from './apps.js';
import { CREDENTIAL_HEADER, EMAIL, HEADER_NAME, REPO, STORAGE_PREFIX, checkShape, isInteger, isObject, isSecureURL } from './validate.js';

export function safeURL(value, base) {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Expected an HTTP(S) URL.');
  return url;
}
export function createConfig(input, { document = globalThis.document } = {}) {
  if (!input) input = JSON.parse(document?.getElementById('fragment-kit-config')?.textContent || '{}');
  for (const key of ['slug', 'name', 'storagePrefix', 'canonicalOrigin', 'recoveryOrigin', 'repo', 'docs', 'gallery', 'documentType']) {
    if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error(`Missing app config: ${key}.`);
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(input.slug) || !STORAGE_PREFIX.test(input.storagePrefix)) throw new Error('Invalid app slug or storage prefix.');
  if (!REPO.test(input.repo)) throw new Error('Invalid GitHub repository.');
  const canonicalOrigin = safeURL(input.canonicalOrigin).href;
  const recoveryOrigin = safeURL(input.recoveryOrigin).href;
  for (const href of [canonicalOrigin, recoveryOrigin]) {
    const url = new URL(href);
    if (url.search || url.hash || !url.pathname.endsWith('/')) throw new Error('App origins must end with / and have no query or fragment.');
  }
  const maxBytes = input.maxBytes ?? MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid maxBytes.');
  const hashbin = validateHashbinConfig(input.hashbin);
  const frozen = Object.freeze({
    ...input, hashbin, ai: validateAiConfig(input.ai), p2pmfa: validateP2pmfaConfig(input.p2pmfa),
    selfHosted: validateSelfHostedConfig(input.selfHosted), apps: validateAppsConfig(input.apps),
    feedback: validateFeedbackConfig(input.feedback), canonicalOrigin, recoveryOrigin, maxBytes,
    hashbinClientId: input.hashbinClientId ?? document?.querySelector('meta[name="hashbin-client-id"]')?.content ?? '',
    docs: safeURL(input.docs, canonicalOrigin).href, gallery: safeURL(input.gallery, canonicalOrigin).href,
    storagePrefix: input.storagePrefix.replace(/:$/, ''),
    allowedHosts: Object.freeze([...new Set([
      new URL(hashbin.serviceBase).hostname, new URL(hashbin.contentBase).hostname, new URL(canonicalOrigin).hostname,
      new URL(recoveryOrigin).hostname,
    ])]),
  });
  registerConfig(frozen, document);
  return frozen;
}
export function redirectUri(config, href = globalThis.location?.href ?? config.recoveryOrigin) {
  const here = new URL(href), canonical = new URL(config.canonicalOrigin);
  return here.origin === canonical.origin && here.pathname.startsWith(canonical.pathname) ? config.canonicalOrigin : config.recoveryOrigin;
}
export function isAppURL(input, config) {
  let url;
  try {
    url = safeURL(input);
  } catch { return false; }
  return [config.canonicalOrigin, config.recoveryOrigin].some(base => {
    const expected = new URL(base);
    return url.origin === expected.origin && [expected.pathname, expected.pathname + 'index.html'].includes(url.pathname);
  });
}

export const HASHBIN_SERVICE_BASE = 'https://hashbin.org/';
export const HASHBIN_CONTENT_BASE = 'https://256t.us/';

/**
 * `hashbin: { serviceBase, contentBase }`: the HashBin instance that publishes and resolves names,
 * and the 256t origin that serves content. Each is an HTTPS origin with no port, path, query or
 * fragment, so saved links on it parse as CIDs. Undefined fields mean hashbin.org and 256t.us.
 */
export function validateHashbinConfig(hashbin) {
  if (hashbin === undefined) hashbin = {};
  if (!hashbin || typeof hashbin !== 'object' || Array.isArray(hashbin) || Object.keys(hashbin).some(k => !['serviceBase', 'contentBase'].includes(k)))
    throw new Error('Invalid HashBin configuration field.');
  const base = (value, fallback, key) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string') throw new Error(`Invalid HashBin ${key}.`);
    let url;
    try {
      url = safeURL(value);
    } catch { throw new Error(`Invalid HashBin ${key}.`); }
    if (url.protocol !== 'https:' || url.port || url.pathname !== '/' || url.search || url.hash || value.includes('?') || value.includes('#'))
      throw new Error(`HashBin ${key} must be an HTTPS origin with no port, path, query or fragment.`);
    return url.href;
  };
  return Object.freeze({
    serviceBase: base(hashbin.serviceBase, HASHBIN_SERVICE_BASE, 'serviceBase'),
    contentBase: base(hashbin.contentBase, HASHBIN_CONTENT_BASE, 'contentBase'),
  });
}

/**
 * `p2pmfa: { check, signedLinks, origin }`: links out to the P2PMFA app (app.p2pmfa.org unless `origin` names
 * another instance's exact HTTPS origin) from a click. No requests, no consent, no keys. Undefined means off.
 */
export function validateP2pmfaConfig(p2pmfa) {
  if (p2pmfa === undefined) return undefined;
  if (!p2pmfa || typeof p2pmfa !== 'object' || Array.isArray(p2pmfa) || Object.keys(p2pmfa).some(k => !['check', 'signedLinks', 'origin'].includes(k)))
    throw new Error('Invalid P2PMFA configuration field.');
  for (const key of ['check', 'signedLinks'])
    if (p2pmfa[key] !== undefined && typeof p2pmfa[key] !== 'boolean') throw new Error(`P2PMFA ${key} must be boolean.`);
  let origin = 'https://app.p2pmfa.org';
  if (p2pmfa.origin !== undefined) {
    let url;
    try {
      url = safeURL(p2pmfa.origin);
    } catch { throw new Error('Invalid P2PMFA origin.'); }
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || ![url.origin, url.origin + '/'].includes(p2pmfa.origin))
      throw new Error('P2PMFA origin must be an exact HTTPS origin with no path.');
    origin = url.origin;
  }
  return Object.freeze({ check: p2pmfa.check === true, signedLinks: p2pmfa.signedLinks === true, origin });
}

/**
 * `feedback`: enabled by default for every Fragment Kit app so users can submit
 * bug reports and feature requests unless the app explicitly suppresses it (`feedback: false`
 * or `{ enabled: false }`).
 */
export function validateFeedbackConfig(feedback) {
  if (feedback === undefined || feedback === true) return Object.freeze({ enabled: true });
  if (feedback === false) return Object.freeze({ enabled: false });
  if (!feedback || typeof feedback !== 'object' || Array.isArray(feedback)) throw new Error('Invalid feedback configuration.');
  const allowed = [
    'enabled', 'appVersion', 'supportEmail', 'subethaTopic', 'webhookUrl', 'webhookHeaders', 'captureConsole', 'captureErrors',
    'captureNetwork', 'problemReports',
  ];
  if (Object.keys(feedback).some(k => !allowed.includes(k))) throw new Error('Invalid feedback configuration field.');
  const out = { enabled: feedback.enabled !== false };
  for (const key of ['enabled', 'captureConsole', 'captureErrors', 'captureNetwork']) {
    if (feedback[key] !== undefined && typeof feedback[key] !== 'boolean') throw new Error(`Feedback ${key} must be boolean.`);
    if (feedback[key] !== undefined) out[key] = feedback[key];
  }
  if (feedback.appVersion !== undefined) {
    if (typeof feedback.appVersion !== 'string' || !feedback.appVersion.trim() || feedback.appVersion.length > 120)
      throw new Error('Invalid feedback appVersion.');
    out.appVersion = feedback.appVersion.trim();
  }
  if (feedback.supportEmail !== undefined) {
    if (typeof feedback.supportEmail !== 'string' || (feedback.supportEmail.trim() && !EMAIL.test(feedback.supportEmail.trim())))
      throw new Error('Invalid feedback supportEmail.');
    out.supportEmail = feedback.supportEmail.trim();
  }
  if (feedback.subethaTopic !== undefined) {
    if (typeof feedback.subethaTopic !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(feedback.subethaTopic))
      throw new Error('Invalid feedback subethaTopic.');
    out.subethaTopic = feedback.subethaTopic;
  }
  if (feedback.webhookUrl !== undefined) {
    if (typeof feedback.webhookUrl !== 'string') throw new Error('Invalid feedback webhookUrl.');
    const url = safeURL(feedback.webhookUrl);
    if (url.hash || !isSecureURL(url)) throw new Error('Feedback webhookUrl must be HTTPS (or HTTP loopback for development) with no fragment.');
    out.webhookUrl = url.href;
  }
  if (feedback.webhookHeaders !== undefined) {
    if (!feedback.webhookHeaders || typeof feedback.webhookHeaders !== 'object' || Array.isArray(feedback.webhookHeaders))
      throw new Error('Invalid feedback webhookHeaders.');
    const headers = {};
    for (const [k, v] of Object.entries(feedback.webhookHeaders)) {
      if (typeof v !== 'string' || !HEADER_NAME.test(k) || v.length > 512) throw new Error('Invalid feedback webhook header.');
      if (CREDENTIAL_HEADER.test(k)) throw new Error('Feedback webhookHeaders must not contain credentials.');
      headers[k] = v;
    }
    out.webhookHeaders = Object.freeze(headers);
  }
  if (feedback.problemReports !== undefined) out.problemReports = validateProblemReports(feedback.problemReports);
  return Object.freeze(out);
}

const AI_ROUTES = ['openrouter', 'openai', 'anthropic', 'gemini', 'local', 'browser', 'paste'];
/** Where an app, an AI host or a gateway is: a secure URL ending in `/`, with no credentials, query or fragment. */
function isBaseURL(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return isSecureURL(url) && !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith('/');
}
const modelName = { test: value => typeof value === 'string' && value.includes(':'), says: 'must name a model as "route:model"' };
const amount = { test: value => Number.isFinite(value) && value >= 0, says: 'must be an amount in USD' };
const endpoint = { test: isBaseURL, says: 'must be an HTTPS URL ending in / (HTTP only on loopback)' };
const AI = {
  deployments: { required: true, test: isObject, says: 'must be an object' },
  routes: {
    required: true,
    test: value => Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(route => AI_ROUTES.includes(route)),
    says: `must list distinct routes from ${AI_ROUTES.join(', ')}`,
  },
  defaults: {}, budget: {},
  models: { test: Array.isArray, says: 'must be a list' },
  layout: { test: value => ['ask-first', 'tabs', 'dialog'].includes(value), says: 'must be ask-first, tabs or dialog' },
  maxBytes: { test: value => isInteger(value, 1, MAX_BYTES), says: `must be 1 to ${MAX_BYTES} bytes` },
};
const AI_DEPLOYMENT = {
  connection: { required: true, test: value => ['direct', 'host', 'gateway'].includes(value), says: 'must be direct, host or gateway' },
  host: endpoint, url: endpoint,
};

/** Validate AI configuration without loading the opt-in AI entry point. */
export function validateAiConfig(ai) {
  if (ai === undefined) return undefined;
  const fail = detail => {
    throw new Error(`Invalid AI configuration: ${detail}.`);
  };
  const check = (value, shape, label) => checkShape(value, shape, label, fail);
  check(ai, AI, 'ai');
  for (const [base, deployment] of Object.entries(ai.deployments)) {
    if (!isBaseURL(base)) fail(`a deployment ${endpoint.says}`);
    check(deployment, AI_DEPLOYMENT, 'ai deployment');
    const { connection, host, url } = deployment;
    if ((host !== undefined) !== (connection === 'host')) fail('a deployment has a host exactly when its connection is host');
    if ((url !== undefined) !== (connection === 'gateway')) fail('a deployment has a url exactly when its connection is gateway');
    if (host && new URL(host).origin === new URL(base).origin) fail('the AI host needs a separate origin');
  }
  if (ai.defaults !== undefined) check(ai.defaults, { generate: modelName, decide: modelName }, 'ai.defaults');
  if (ai.budget !== undefined) check(ai.budget, { total: amount, day: amount, month: amount }, 'ai.budget');
  return Object.freeze(structuredClone(ai));
}
