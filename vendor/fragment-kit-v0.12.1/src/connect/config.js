import { ServiceError } from './errors.js';
import { checkShape, deepFreeze, deploymentBase, exactURL, hasHidden, isInteger, isPlainObject } from '../core/validate.js';

export const DBA_FRAME = 'https://devicebasedauth.org/frame/v1.2/';
/** Release 1.4: 1.2 plus durable gate requests (DBA B20 FK1). Opt-in. */
export const DURABLE_DBA_FRAME = 'https://devicebasedauth.org/frame/v1.4/';
/**
 * Release 1.6: 1.4's durable gates, 1.3's capped circle-policy read, and a check whether the stored credential was
 * revoked before it is reused, so a person who revoked the app can connect again.
 */
export const RECONNECT_DBA_FRAME = 'https://devicebasedauth.org/frame/v1.6/';
/** Immutable frame releases with composite manifests (same protocol; 1.2 knows more shared hosts). */
export const MANIFEST_DBA_FRAMES = Object.freeze(['https://devicebasedauth.org/frame/v1.1/', DBA_FRAME, DURABLE_DBA_FRAME, RECONNECT_DBA_FRAME]);
export const LEGACY_DBA_FRAME = 'https://devicebasedauth.org/frame/v1/';
/**
 * Default service origins and DBA audiences: devicebasedauth.org's frame enforces this list. A self-hosted instance
 * sets `services.<name>.origin` and its own DBA frame (`services.dba.frame`), whose site list names that origin.
 */
export const SERVICES = Object.freeze({
  cronly: Object.freeze({ origin: 'https://cronly.org', audience: 'cronly.org', actions: Object.freeze(['read', 'run', 'change', 'account:read']) }),
  subetha: Object.freeze({
    origin: 'https://subetha.us', audience: 'subetha.us',
    actions: Object.freeze(['publish', 'subscribe', 'notify', 'account:read', 'topics:setup']),
  }),
  hashbin: Object.freeze({
    origin: 'https://hashbin.org', audience: 'hashbin.org',
    actions: Object.freeze(['content:write', 'aliases:read', 'aliases:write', 'aliases:share', 'aliases:purchase', 'account:read']),
  }),
  // The vault. A kit app may only ask to use a secret; approving and managing stay on notjustme.us (device-signed statements).
  notjustme: Object.freeze({ origin: 'https://notjustme.us', audience: 'notjustme.us', actions: Object.freeze(['request']) }),
});
export const NAMESPACE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A notjustme.us secret id. */
export const SECRET_ID = /^sec_[0-9a-f]{20}$/;
/** The frame's shared-origin hosts (devicebasedauth.org frame 1.2 `origins.js`): the host itself and its subdomains. */
export const SHARED_HOSTS = Object.freeze(['github.io', 'gitlab.io', 'codeberg.page', 'bitbucket.io', 'srht.site', 'sharepoint.com', 'googleusercontent.com']);
/** The most one budget period may be set to, in USD. */
export const BUDGET_LIMIT = 10000;

const fail = detail => {
  throw new ServiceError('config', `Invalid services configuration: ${detail}.`);
};
/** Each service's origin and DBA audience (its host): the configured origin or the default. */
export function serviceSite(name, configured) {
  const value = configured ?? SERVICES[name].origin;
  return Object.freeze({ origin: value, audience: new URL(value).host });
}
export const isSharedHost = hostname => {
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  return SHARED_HOSTS.some(base => host === base || host.endsWith('.' + base));
};
/** DBA manifests carry budgets in exact micro-dollars: at most six decimals. */
export const microBudget = value => Number.isFinite(value) && value >= 0 && value <= BUDGET_LIMIT && Math.abs(value * 1e6 - Math.round(value * 1e6)) <= 1e-6;

// The configuration as data: each field, what it may hold, and how a refusal ends "<service>.<field> …".
const isDistinct = (value, max, test) =>
  Array.isArray(value) && value.length > 0 && value.length <= max && new Set(value).size === value.length && value.every(test);
const flag = { test: value => typeof value === 'boolean', says: 'must be true or false' };
const usd = { required: true, test: microBudget, says: `must be 0–${BUDGET_LIMIT} USD with at most six decimals` };
const origin = { test: value => exactURL(value, { origin: true }) !== null, says: 'must be an exact HTTPS origin (HTTP only on loopback) with no path' };
const frame = { required: true, test: value => exactURL(value) !== null, says: 'must be an exact HTTPS URL ending in / (HTTP only on loopback)' };
const actions = name => ({
  required: true, test: value => isDistinct(value, Infinity, action => SERVICES[name].actions.includes(action)),
  says: `must be a subset of ${SERVICES[name].actions.join(', ')}`,
});
const MONTH = { month: usd };
const COMMON = {
  routes: { required: true, test: value => isDistinct(value, 1, route => route === 'dba'), says: 'must be ["dba"]; no other route exists in this version' },
  origin,
  // Optional per-site monthly share; DBA monitors the combined limit as well as each share.
  budget: {},
};
const NAMED = {
  ...COMMON,
  wholeAccount: flag,
  namespaces: {
    test: value => isDistinct(value, 8, ns => ns === '*' || (typeof ns === 'string' && ns.length <= 40 && NAMESPACE.test(ns))),
    says: `must list 1–8 distinct namespaces matching ${NAMESPACE}`,
  },
};
const SHAPES = {
  cronly: { ...NAMED, actions: actions('cronly') },
  subetha: { ...NAMED, actions: actions('subetha'), push: {} },
  // HashBin ignores grant resources, so its grant is always account-wide: no namespaces, nothing to scope.
  hashbin: { ...COMMON, actions: actions('hashbin'), retentionMonths: { test: value => isInteger(value, 1, 120), says: 'must be an integer from 1 to 120' } },
  // `request` only, on the secrets the app lists. The grant always names them (`secret:<id>`), because the vault treats
  // an unscoped credential as the person's own device (its STATUS K3).
  notjustme: {
    ...COMMON,
    actions: {
      required: true, test: value => isDistinct(value, 1, action => action === 'request'),
      says: 'must be ["request"]; approving and managing happen on notjustme.us',
    },
    secrets: {
      required: true, test: value => isDistinct(value, 8, id => typeof id === 'string' && SECRET_ID.test(id)),
      says: 'must list 1–8 distinct secret ids (sec_ and 20 hex digits)',
    },
    reveal: { test: value => value === false, says: 'is not available yet: it needs the notjustme.us requester frame' },
  },
};
const PUSH = { notification: { test: value => ['generic', 'text'].includes(value), says: 'must be "generic" or "text"' } };
const ROOT = {
  dba: { required: true }, cronly: {}, subetha: {}, hashbin: {}, notjustme: {},
  deployments: { required: true, test: value => isPlainObject(value) && Object.keys(value).length > 0, says: 'must list at least one deployment' },
  budget: { required: true },
  purpose: {
    test: value => typeof value === 'string' && value.trim() !== '' && value.length <= 1000 && !hasHidden(value),
    says: 'must be 1–1000 plain-text characters',
  },
};
const check = (value, shape, label) => checkShape(value, shape, label, fail);

/** What every service has: its shape checked, its actions, site and monthly share. */
function common(name, value, combined) {
  check(value, SHAPES[name], name);
  if (value.budget !== undefined) {
    check(value.budget, MONTH, `${name}.budget`);
    if (value.budget.month > combined.month) fail(`${name}.budget.month must not exceed services.budget.month`);
  }
  return {
    routes: ['dba'], actions: [...value.actions], ...serviceSite(name, value.origin && new URL(value.origin).origin),
    ...(value.budget ? { budget: { month: value.budget.month } } : {}),
  };
}
function namespacesOf(name, value, slug) {
  if (value.namespaces === undefined && (typeof slug !== 'string' || !NAMESPACE.test(slug)))
    fail(`${name}.namespaces is required because the app slug is not a valid namespace`);
  const namespaces = [...value.namespaces ?? [slug]], all = namespaces.includes('*');
  if (all && (value.wholeAccount !== true || namespaces.length !== 1)) fail(`${name} namespace "*" needs wholeAccount: true and no other namespace`);
  if (!all && value.wholeAccount === true) fail(`${name}.wholeAccount needs namespaces ["*"]`);
  return namespaces;
}
/** cronly and subetha name jobs and topics by namespace. */
function named(name, value, combined, slug) {
  const result = { ...common(name, value, combined), namespaces: namespacesOf(name, value, slug), wholeAccount: value.wholeAccount === true };
  // A grant's resources limit every action in it, and a manifest holds one grant per site, so the account summary needs the whole account.
  if (value.actions.includes('account:read') && !result.wholeAccount)
    fail(`${name} account:read needs wholeAccount: true (devicebasedauth.org resources apply to every action in a site's grant)`);
  return result;
}
const READERS = {
  cronly: named.bind(null, 'cronly'),
  subetha(value, combined, slug) {
    const result = named('subetha', value, combined, slug), notify = value.actions.includes('notify');
    if (notify && (!value.actions.includes('subscribe') || value.push === undefined)) fail('subetha notify needs the subscribe action and subetha.push');
    if (value.push === undefined) return result;
    if (!notify) fail('subetha.push needs the notify action');
    check(value.push, PUSH, 'subetha.push');
    return { ...result, push: { notification: value.push.notification ?? 'generic' } };
  },
  hashbin(value, combined) {
    const result = common('hashbin', value, combined);
    if (value.actions.includes('aliases:purchase') && !value.actions.includes('aliases:read'))
      fail('hashbin aliases:purchase needs aliases:read (the price comes from the alias list)');
    if (value.actions.includes('aliases:share') && !value.actions.includes('aliases:read'))
      fail('hashbin aliases:share needs aliases:read (joining a name reads it)');
    return { ...result, wholeAccount: true, retentionMonths: value.retentionMonths ?? 1 };
  },
  notjustme: (value, combined) => ({ ...common('notjustme', value, combined), wholeAccount: false, secrets: [...value.secrets], reveal: false }),
};

function readDeployments(value, frameOrigin) {
  const deployments = {};
  for (const [href, deployment] of Object.entries(value)) {
    const url = exactURL(href);
    if (!url) fail('a deployment must be an exact HTTPS URL ending in / (HTTP only on loopback)');
    if (url.origin === frameOrigin) fail('a deployment cannot share the frame origin');
    check(deployment, { dba: flag }, 'deployment');
    deployments[href] = { dba: deployment.dba ?? !isSharedHost(url.hostname) };
  }
  return deployments;
}
/** Every site the frame may reach, enabled or not, so audiences and links never fall back to another instance. */
function readSites(services, frameOrigin) {
  const sites = Object.fromEntries(Object.keys(SERVICES).map(name =>
    [name, services[name] ? { origin: services[name].origin, audience: services[name].audience } : serviceSite(name)]));
  const hosts = Object.values(sites).map(site => site.audience);
  if (new Set(hosts).size !== hosts.length) fail('each service needs its own origin');
  if (Object.values(sites).some(site => site.origin === frameOrigin)) fail('a service cannot share the frame origin');
  return sites;
}

/** Validate `config.services`. Invalid configuration throws; undefined means services are off. */
export function validateServicesConfig(services, { slug } = {}) {
  if (services === undefined) return undefined;
  check(services, ROOT, 'services');
  check(services.dba, { frame }, 'services.dba');
  const frameURL = new URL(services.dba.frame);
  // devicebasedauth.org serves only its listed releases; another DBA instance serves its own frame (protocol 1.1 or later).
  if (frameURL.hostname === new URL(DBA_FRAME).hostname && ![...MANIFEST_DBA_FRAMES, LEGACY_DBA_FRAME].includes(frameURL.href))
    fail(`services.dba.frame on devicebasedauth.org must be exactly ${DBA_FRAME}`);
  const enabled = Object.keys(SERVICES).filter(name => services[name] !== undefined);
  if (!enabled.length) fail('enable cronly, subetha, hashbin or notjustme');
  check(services.budget, { day: usd, ...MONTH }, 'services.budget');
  const budget = { day: services.budget.day, month: services.budget.month };
  const result = {
    ...(services.purpose ? { purpose: services.purpose } : {}), dba: { frame: frameURL.href },
    deployments: readDeployments(services.deployments, frameURL.origin), budget,
  };
  for (const name of enabled) result[name] = READERS[name](services[name], budget, slug);
  result.sites = readSites(result, frameURL.origin);
  return deepFreeze(result);
}

/** Longest matching deployment base, as for AI. Unmatched deployments get no services. */
export function servicesDeployment(services, href) {
  const match = deploymentBase(Object.keys(services.deployments), href);
  return match ? { base: match, dba: services.deployments[match].dba, shared: isSharedHost(new URL(match).hostname) } : null;
}
