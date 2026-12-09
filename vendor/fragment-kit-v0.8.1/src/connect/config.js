import { ServiceError } from './errors.js';

export const DBA_FRAME = 'https://devicebasedauth.org/frame/v1.2/';
/** Release 1.4: 1.2 plus durable gate requests (DBA B20 FK1). Opt-in until DBA deploys it; then it becomes the default. */
export const DURABLE_DBA_FRAME = 'https://devicebasedauth.org/frame/v1.4/';
/** Immutable frame releases with composite manifests (same protocol; 1.2 knows more shared hosts). */
export const MANIFEST_DBA_FRAMES = Object.freeze(['https://devicebasedauth.org/frame/v1.1/', DBA_FRAME, DURABLE_DBA_FRAME]);
export const LEGACY_DBA_FRAME = 'https://devicebasedauth.org/frame/v1/';
/** Exact service origins and DBA audiences. The frame enforces the same list. */
export const SERVICES = Object.freeze({
  cronly: Object.freeze({ origin: 'https://cronly.org', audience: 'cronly.org', actions: Object.freeze(['read', 'run', 'change', 'account:read']) }),
  subetha: Object.freeze({ origin: 'https://subetha.us', audience: 'subetha.us', actions: Object.freeze(['publish', 'subscribe', 'notify', 'account:read', 'topics:setup']) }),
  hashbin: Object.freeze({ origin: 'https://hashbin.org', audience: 'hashbin.org', actions: Object.freeze(['content:write', 'aliases:read', 'aliases:write', 'aliases:purchase', 'account:read']) }),
  // The vault. A kit app may only ask to use a secret; approving and managing stay on notjustme.us (device-signed statements).
  notjustme: Object.freeze({ origin: 'https://notjustme.us', audience: 'notjustme.us', actions: Object.freeze(['request']) }),
});
export const NAMESPACE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** The frame's shared-origin hosts (devicebasedauth.org frame 1.2 `origins.js`): the host itself and its subdomains. */
export const SHARED_HOSTS = Object.freeze(['github.io', 'gitlab.io', 'codeberg.page', 'bitbucket.io', 'srht.site', 'sharepoint.com', 'googleusercontent.com']);

const fail = detail => { throw new ServiceError('config', `Invalid services configuration: ${detail}.`); };
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function only(value, allowed, label) {
  if (!plain(value)) fail(`${label} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`unknown ${label} field ${JSON.stringify(key)}`);
  return value;
}
function base(value, label) {
  let url;
  try { url = new URL(value); } catch { fail(`${label} is not a URL`); }
  const loopback = url.protocol === 'http:' && LOOPBACK.includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/') || url.href !== value) fail(`${label} must be an exact HTTPS URL ending in / (HTTP only on loopback)`);
  return url;
}
export const isSharedHost = hostname => { const host = String(hostname).toLowerCase().replace(/\.$/, ''); return SHARED_HOSTS.some(base => host === base || host.endsWith('.' + base)); };
/** DBA manifests carry budgets in exact micro-dollars: at most six decimals. */
export const microBudget = value => Number.isFinite(value) && value >= 0 && value <= 10000 && Math.abs(value * 1e6 - Math.round(value * 1e6)) <= 1e-6;

function service(name, value, slug, combined) {
  const info = SERVICES[name];
  only(value, ['routes', 'namespaces', 'wholeAccount', 'actions', 'budget', ...(name === 'subetha' ? ['push'] : [])], name);
  if (!Array.isArray(value.routes) || value.routes.length !== 1 || value.routes[0] !== 'dba') fail(`${name}.routes must be ["dba"]; no other route exists in this version`);
  if (value.wholeAccount !== undefined && typeof value.wholeAccount !== 'boolean') fail(`${name}.wholeAccount must be boolean`);
  let namespaces = value.namespaces;
  if (namespaces === undefined) {
    if (typeof slug !== 'string' || !NAMESPACE.test(slug)) fail(`${name}.namespaces is required because the app slug is not a valid namespace`);
    namespaces = [slug];
  }
  if (!Array.isArray(namespaces) || !namespaces.length || namespaces.length > 8 || new Set(namespaces).size !== namespaces.length) fail(`${name}.namespaces must list 1–8 distinct namespaces`);
  for (const ns of namespaces) {
    if (ns === '*') { if (value.wholeAccount !== true || namespaces.length !== 1) fail(`${name} namespace "*" needs wholeAccount: true and no other namespace`); }
    else if (typeof ns !== 'string' || ns.length > 40 || !NAMESPACE.test(ns)) fail(`${name} namespace ${JSON.stringify(ns)} must match ${NAMESPACE}`);
  }
  if (value.wholeAccount === true && namespaces[0] !== '*') fail(`${name}.wholeAccount needs namespaces ["*"]`);
  if (!Array.isArray(value.actions) || !value.actions.length || new Set(value.actions).size !== value.actions.length || value.actions.some(a => !info.actions.includes(a))) fail(`${name}.actions must be a subset of ${info.actions.join(', ')}`);
  // A grant's resources limit every action in it, and a manifest holds one grant per site, so the account summary needs the whole account.
  if (value.actions.includes('account:read') && value.wholeAccount !== true) fail(`${name} account:read needs wholeAccount: true (devicebasedauth.org resources apply to every action in a site's grant)`);
  const result = { routes: ['dba'], namespaces: [...namespaces], wholeAccount: value.wholeAccount === true, actions: [...value.actions] };
  // Optional per-site monthly share; DBA monitors the combined limit as well as each share.
  if (value.budget !== undefined) {
    only(value.budget, ['month'], `${name}.budget`);
    if (!microBudget(value.budget.month) || value.budget.month > combined.month) fail(`${name}.budget.month must be 0–services.budget.month USD with at most six decimals`);
    result.budget = { month: value.budget.month };
  }
  if (name === 'subetha') {
    if (value.actions.includes('notify') && (!value.actions.includes('subscribe') || value.push === undefined)) fail('subetha notify needs the subscribe action and subetha.push');
    if (value.push !== undefined) {
      if (!value.actions.includes('notify')) fail('subetha.push needs the notify action');
      only(value.push, ['notification'], 'subetha.push');
      const notification = value.push.notification ?? 'generic';
      if (!['generic', 'text'].includes(notification)) fail('subetha.push.notification must be "generic" or "text"');
      result.push = { notification };
    }
  }
  return result;
}

/** HashBin ignores grant resources, so its grant is always account-wide: no namespaces, nothing to scope. */
function hashbin(value, combined) {
  const info = SERVICES.hashbin;
  only(value, ['routes', 'actions', 'retentionMonths', 'budget'], 'hashbin');
  if (!Array.isArray(value.routes) || value.routes.length !== 1 || value.routes[0] !== 'dba') fail('hashbin.routes must be ["dba"]; no other route exists in this version');
  if (!Array.isArray(value.actions) || !value.actions.length || new Set(value.actions).size !== value.actions.length || value.actions.some(a => !info.actions.includes(a))) fail(`hashbin.actions must be a subset of ${info.actions.join(', ')}`);
  if (value.actions.includes('aliases:purchase') && !value.actions.includes('aliases:read')) fail('hashbin aliases:purchase needs aliases:read (the price comes from the alias list)');
  const retentionMonths = value.retentionMonths ?? 1;
  if (!Number.isSafeInteger(retentionMonths) || retentionMonths < 1 || retentionMonths > 120) fail('hashbin.retentionMonths must be an integer from 1 to 120');
  const result = { routes: ['dba'], wholeAccount: true, actions: [...value.actions], retentionMonths };
  if (value.budget !== undefined) {
    only(value.budget, ['month'], 'hashbin.budget');
    if (!microBudget(value.budget.month) || value.budget.month > combined.month) fail('hashbin.budget.month must be 0–services.budget.month USD with at most six decimals');
    result.budget = { month: value.budget.month };
  }
  return result;
}

/**
 * notjustme.us: `request` only, on the secrets the app lists. The grant always names them (`secret:<id>`), because
 * the vault treats an unscoped credential as the person's own device (its STATUS K3). Revealing into the app (N1)
 * waits for the vault's requester frame.
 */
function notjustme(value, combined) {
  only(value, ['routes', 'actions', 'secrets', 'reveal', 'budget'], 'notjustme');
  if (!Array.isArray(value.routes) || value.routes.length !== 1 || value.routes[0] !== 'dba') fail('notjustme.routes must be ["dba"]; no other route exists in this version');
  if (!Array.isArray(value.actions) || value.actions.length !== 1 || value.actions[0] !== 'request') fail('notjustme.actions must be ["request"]; approving and managing happen on notjustme.us');
  if (value.reveal !== undefined && value.reveal !== false) fail('notjustme.reveal is not available yet: it needs the notjustme.us requester frame');
  const secrets = value.secrets;
  if (!Array.isArray(secrets) || !secrets.length || secrets.length > 8 || new Set(secrets).size !== secrets.length || secrets.some(id => typeof id !== 'string' || !/^sec_[0-9a-f]{20}$/.test(id))) fail('notjustme.secrets must list 1–8 distinct secret ids (sec_ and 20 hex digits)');
  const result = { routes: ['dba'], wholeAccount: false, actions: ['request'], secrets: [...secrets], reveal: false };
  if (value.budget !== undefined) {
    only(value.budget, ['month'], 'notjustme.budget');
    if (!microBudget(value.budget.month) || value.budget.month > combined.month) fail('notjustme.budget.month must be 0–services.budget.month USD with at most six decimals');
    result.budget = { month: value.budget.month };
  }
  return result;
}

/** Validate `config.services`. Invalid configuration throws; undefined means services are off. */
export function validateServicesConfig(services, { slug } = {}) {
  if (services === undefined) return undefined;
  only(services, ['dba', 'cronly', 'subetha', 'hashbin', 'notjustme', 'deployments', 'budget', 'purpose'], 'services');
  only(services.dba, ['frame'], 'services.dba');
  const frame = base(services.dba.frame, 'services.dba.frame');
  if (frame.protocol === 'https:' && ![...MANIFEST_DBA_FRAMES, LEGACY_DBA_FRAME].includes(frame.href)) fail(`services.dba.frame must be exactly ${DBA_FRAME}`);
  if (!services.cronly && !services.subetha && !services.hashbin && !services.notjustme) fail('enable cronly, subetha, hashbin or notjustme');
  only(services.deployments, Object.keys(services.deployments ?? {}), 'services.deployments');
  const deployments = {};
  for (const [href, value] of Object.entries(services.deployments)) {
    const url = base(href, 'deployment');
    if (url.origin === frame.origin) fail('a deployment cannot share the frame origin');
    only(value, ['dba'], 'deployment');
    if (value.dba !== undefined && typeof value.dba !== 'boolean') fail('deployment dba must be boolean');
    deployments[href] = { dba: value.dba ?? !isSharedHost(url.hostname) };
  }
  if (!Object.keys(deployments).length) fail('list at least one deployment');
  only(services.budget, ['day', 'month'], 'services.budget');
  for (const period of ['day', 'month']) if (!microBudget(services.budget[period])) fail(`services.budget.${period} must be 0–10000 USD with at most six decimals`);
  if (services.purpose !== undefined && (typeof services.purpose !== 'string' || !services.purpose.trim() || services.purpose.length > 1000 || /[\p{Cc}\p{Cf}]/u.test(services.purpose))) fail('services.purpose must be 1–1000 plain-text characters');
  const result = { ...(services.purpose ? { purpose: services.purpose } : {}), dba: { frame: frame.href }, deployments, budget: { day: services.budget.day, month: services.budget.month } };
  for (const name of ['cronly', 'subetha']) if (services[name] !== undefined) result[name] = service(name, services[name], slug, result.budget);
  if (services.hashbin !== undefined) result.hashbin = hashbin(services.hashbin, result.budget);
  if (services.notjustme !== undefined) result.notjustme = notjustme(services.notjustme, result.budget);
  return deepFreeze(result);
}
function deepFreeze(value) { for (const item of Object.values(value)) if (item && typeof item === 'object') deepFreeze(item); return Object.freeze(value); }

/** Longest matching deployment base, as for AI. Unmatched deployments get no services. */
export function servicesDeployment(services, href) {
  let here;
  try { here = new URL(href); } catch { return null; }
  const match = Object.keys(services.deployments).sort((a, b) => b.length - a.length).find(entry => { const url = new URL(entry); return here.origin === url.origin && here.pathname.startsWith(url.pathname); });
  return match ? { base: match, dba: services.deployments[match].dba, shared: isSharedHost(new URL(match).hostname) } : null;
}
