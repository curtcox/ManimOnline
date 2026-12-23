// Opt-in services entry point. The ordinary kit entry never imports it.
import { validateServicesConfig, servicesDeployment, serviceSite, SERVICES, LEGACY_DBA_FRAME } from './config.js';
import { ServiceError, hostText } from './errors.js';
import { createDbaFrame, REQUEST_STATES } from './dba.js';
import { createTransport, serviceHosts } from './transport.js';
import { createPaid } from './paid.js';
import { createCronly } from './cronly.js';
import { createSubetha } from './subetha.js';
import { createPush } from './push.js';
import { createHashbin } from './hashbin.js';
import { createBalances } from './balance.js';
import { createPending } from './gated.js';
import { createNotjustme } from './notjustme.js';
import { createBudget } from '../core/budget.js';
import { isPlainObject, removeHidden } from '../core/validate.js';
import { KIB } from '../core/limits.js';
import { createStorage } from '../core/storage.js';
import { registerServices } from '../core/runtime-context.js';

export {
  validateServicesConfig, servicesDeployment, serviceSite, DBA_FRAME, DURABLE_DBA_FRAME, RECONNECT_DBA_FRAME, MANIFEST_DBA_FRAMES,
  LEGACY_DBA_FRAME, SERVICES, SHARED_HOSTS, isSharedHost,
} from './config.js';
export { ServiceError } from './errors.js';
export { createDbaFrame, FRAME_VERSION, FRAME_LIMITS, REQUEST_STATES, GATE_STATES } from './dba.js';
export { PENDING_STATES, PENDING_LIMIT, requestDigest } from './gated.js';
export { NOTJUSTME_ORIGIN, REQUEST_STATES as NOTJUSTME_STATES } from './notjustme.js';
export { createP2pmfaHandoffs, P2PMFA_ORIGIN, p2pmfaCID } from './p2pmfa.js';
export { PUSH_MESSAGES, parseHandover } from './push.js';
export { createConnectPanel } from './ui/consent.js';
export { createPendingList } from './ui/pending.js';
export { createJobsPanel } from './ui/jobs.js';
export { createMessagesPanel } from './ui/messages.js';
export { createRequestsPanel } from './ui/requests.js';
export { createP2pmfaNotice } from './ui/p2pmfa.js';

/** Grants requested from the frame: per-app namespaces, the app's actions, the monthly cap. */
export function servicesGrants(services) {
  const grants = [], cap = name => ({ spend_usd_per_month: services[name].budget?.month ?? services.budget.month });
  const audience = name => (services.sites?.[name] ?? serviceSite(name)).audience;
  if (services.cronly) {
    const { namespaces, wholeAccount, actions } = services.cronly;
    grants.push({
      audience: audience('cronly'), actions: actions.map(a => `cronly:${a}`),
      ...(wholeAccount ? {} : { resources: namespaces.flatMap(ns => [`job:${ns}--*`, `action:${ns}--*`]) }), limits: cap('cronly'),
    });
  }
  if (services.subetha) {
    const { namespaces, wholeAccount, actions } = services.subetha;
    // `account:read` names no topic, so a grant that holds it cannot list topic resources: it reaches every topic the account can.
    const resources = !wholeAccount ? namespaces.map(ns => `@me/${ns}_*`) : actions.includes('account:read') ? null : ['@me/*'];
    grants.push({ audience: audience('subetha'), actions: actions.map(a => `subetha:${a}`), ...(resources ? { resources } : {}), limits: cap('subetha') });
  }
  // HashBin ignores resources; its grant always covers the whole HashBin account.
  if (services.hashbin) grants.push({ audience: audience('hashbin'), actions: services.hashbin.actions.map(a => `hashbin:${a}`), limits: cap('hashbin') });
  // Always the listed secrets: the vault treats a credential without resources as the person's own device.
  if (services.notjustme)
    grants.push({
      audience: audience('notjustme'), actions: ['notjustme:request'], resources: services.notjustme.secrets.map(id => `secret:${id}`),
      limits: cap('notjustme'),
    });
  return grants;
}

/** devicebasedauth.org refuses serialized manifests above 8 KiB. */
export const MANIFEST_LIMIT = 8 * KIB;
const secretCount = secrets => `${secrets.length === 1 ? 'one secret' : `${secrets.length} secrets`} (${secrets.join(', ')})`;

/** One composite consent; the issuer monitors the combined cap as well as each site caveat. */
export function servicesManifest(services, { name, purpose, origin }) {
  // devicebasedauth.org app manifests name only its own sibling sites; an app that uses notjustme.us connects with plain grants.
  if (services.notjustme)
    throw new ServiceError('config',
      hostText('Invalid services configuration: devicebasedauth.org app manifests cannot include notjustme.us yet; the app connects with plain grants.',
        serviceHosts({ host: new URL(services.dba?.frame ?? 'https://devicebasedauth.org/').host }, services.sites)));
  // Whole code points only, so a cut never leaves half a surrogate pair; never blank after trimming.
  const clean = (value, fallback, max) => {
    let out = '';
    for (const c of removeHidden(String(value || '')).trim()) {
      if (out.length + c.length > max) break;
      out += c;
    }
    return out.trim() || fallback;
  };
  const manifest = { dba_app: 1, name: clean(name, 'Static web app', 100), origins: [origin],
    purpose: clean(purpose, 'Use the declared scheduling, messaging and publishing services for this app.', 1000),
    grants: servicesGrants(services).map(grant => ({
      aud: grant.audience, actions: grant.actions, ...(grant.resources ? { resources: grant.resources } : {}),
      budget_usd_per_month: grant.limits.spend_usd_per_month,
    })),
    budget_usd_per_month: services.budget.month };
  if (new TextEncoder().encode(JSON.stringify(manifest)).length > MANIFEST_LIMIT)
    throw new ServiceError('config', 'Invalid services configuration: the app manifest exceeds 8 KiB; shorten the purpose or the namespaces.');
  return manifest;
}

export async function createServices({
  config, type, href, budget: suppliedBudget, storage: suppliedStorage, document = globalThis.document, location = globalThis.location,
  navigator = globalThis.navigator, Notification = globalThis.Notification, PushManager = globalThis.PushManager, attach, now, frameTimeout,
} = {}) {
  void type;
  const services = validateServicesConfig(config?.services, config);
  if (!services) return null;
  // Creation does no network work and creates no frame.
  const deployment = servicesDeployment(services, href ?? location?.href);
  const reason = !deployment
    ? 'Services are not enabled for this deployment.'
    : !deployment.dba ? 'Services are off on this shared recovery address. Open the app at its own address to use them.' : null;
  const storage = suppliedStorage ?? createStorage({ prefix: config.storagePrefix });
  const budget = suppliedBudget
    ?? createBudget({
      total: Number.MAX_SAFE_INTEGER, day: services.budget.day, month: services.budget.month, storage, key: 'services:budget',
      label: 'Services',
    });
  const manifest = () =>
    servicesManifest(services, {
      name: config.name, purpose: services.purpose ?? config.description,
      origin: location?.origin ?? new URL(href ?? deployment.base).origin,
    });
  const frame = createDbaFrame({ frameUrl: services.dba.frame, sites: services.sites, document, location, attach, timeout: frameTimeout });
  let balances = null;
  const available = !reason;
  // Calls a gate holds (frame release 1.4) are kept as pending operations: ids and digests only.
  const pending = available ? createPending({ storage, budget, frame, ...(now ? { now } : {}) }) : null;
  const transport = createTransport({ frame, sites: services.sites, pending, onBalance: (service, value) => balances?.observe(service, value) });
  const paid = createPaid({ budget, pending, ...(now ? { now } : {}) });
  balances = createBalances({ transport, paid, allowed: Object.keys(SERVICES).filter(name => services[name]?.actions.includes('account:read')) });
  const cronly = available && services.cronly ? createCronly({ transport, paid, config: services.cronly }) : null;
  const subetha = available && services.subetha ? createSubetha({ transport, paid, config: services.subetha, storage }) : null;
  const hashbin = available && services.hashbin ? createHashbin({ transport, paid, config: services.hashbin }) : null;
  const notjustme = available && services.notjustme
    ? createNotjustme({ transport, paid, frame, config: services.notjustme, window: document?.defaultView ?? globalThis.window, document }) : null;
  const push = subetha && services.subetha.push
    ? createPush({ transport, paid, subetha, config: services.subetha, storage, appName: config.name, navigator, Notification, PushManager })
    : null;
  // Each paid operation, the method that resumes it, and how many arguments come before its options.
  const resumable = {
    ...(cronly ? {
      'cronly.jobs.save': [cronly.jobs.save, 2], 'cronly.jobs.pause': [cronly.jobs.pause, 1],
      'cronly.jobs.resume': [cronly.jobs.resume, 1], 'cronly.jobs.remove': [cronly.jobs.remove, 1],
      'cronly.actions.save': [cronly.actions.save, 2], 'cronly.run': [cronly.run, 2], 'cronly.triggers.create': [cronly.triggers.create, 2],
      'cronly.triggers.revoke': [cronly.triggers.revoke, 2],
    } : {}),
    ...(subetha ? { 'subetha.send': [subetha.send, 2] } : {}),
    ...(hashbin ? { 'hashbin.publish': [hashbin.publish, 1], 'hashbin.aliases.create': [hashbin.aliases.create, 2] } : {}),
  };
  const pendingApi = pending ? Object.freeze({
    list: () => pending.list(),
    get: id => pending.get(id),
    refresh: () => pending.refresh(),
    cancel: id => pending.cancel(id),
    onChange: listener => pending.onChange(listener),
    /**
     * From a click: sends a held call once its gate allows it. Pass the original call's arguments again (the document,
     * message or definition); the kit rebuilds the request and refuses one whose digest differs. Resolves with the
     * original method's result.
     */
    resume(id, ...args) {
      const item = pending.get(id);
      if (!item) return Promise.reject(new ServiceError('not_found', 'There is no such waiting request.'));
      const entry = resumable[item.operation];
      if (!entry) return Promise.reject(new ServiceError('unavailable', 'This app cannot resume that request.'));
      const [method, arity] = entry, options = isPlainObject(args[arity]) ? args[arity] : {};
      const { confirmedCost: _ignored, ...rest } = options;
      return method(...Array.from({ length: arity }, (_, i) => args[i]), { ...rest, pending: id });
    },
  }) : null;
  let destroyed = false;
  const live = () => {
    if (destroyed) throw new ServiceError('closed', 'Services are closed.');
  };
  const unavailable = () => new ServiceError('unavailable', reason);
  const client = {
    available, reason, deployment: deployment ? { ...deployment } : null, budget, cronly, subetha, hashbin, notjustme, push, pending: pendingApi,
    /** The configured hosts (`dba` and each service), for text that names them. */
    hosts: transport?.hosts ?? serviceHosts(null, services.sites),
    /** What the consent dialog shows before anything is sent. */
    describe() {
      const destinations = [];
      if (services.cronly)
        destinations.push({
          service: 'cronly', origin: services.sites.cronly.origin, namespaces: [...services.cronly.namespaces],
          actions: [...services.cronly.actions],
          names: (services.cronly.wholeAccount
            ? 'every job on your cronly account'
            : services.cronly.namespaces.map(ns => `jobs named ${ns}--…`).join(', '))
              + (services.cronly.actions.includes('account:read') ? ', and the account balance' : ''),
        });
      if (services.subetha)
        destinations.push({
          service: 'subetha', origin: services.sites.subetha.origin, namespaces: [...services.subetha.namespaces],
          actions: [...services.subetha.actions],
          names: services.subetha.wholeAccount
            ? (services.subetha.actions.includes('account:read')
              ? 'every topic your subetha account can reach, and the account balance' : 'every topic on your subetha account')
            : services.subetha.namespaces.map(ns => `topics @you/${ns}_…`).join(', '),
        });
      if (services.hashbin)
        destinations.push({ service: 'hashbin', origin: services.sites.hashbin.origin, namespaces: [], actions: [...services.hashbin.actions],
          names: 'your whole HashBin account (HashBin access cannot be limited to names)'
            + (services.hashbin.actions.includes('account:read') ? ', and the account balance' : '') });
      if (services.notjustme) destinations.push({ service: 'notjustme', origin: services.sites.notjustme.origin, namespaces: [], actions: ['request'],
        names: `drills on ${secretCount(services.notjustme.secrets)}, and nothing else on your account; approving and revealing stay on `
          + services.sites.notjustme.audience });
      // Plain grants (no app manifest) when notjustme.us is included: devicebasedauth.org then monitors no combined budget.
      return {
        available, reason, manifest: available && !services.notjustme ? manifest() : null, combinedBudget: !services.notjustme,
        via: new URL(services.dba.frame).origin, destinations, budget: { ...services.budget }, sharedOrigin: Boolean(deployment?.shared),
        push: push ? services.subetha.push.notification : null,
        balances: Object.keys(SERVICES).filter(name => services[name]?.actions.includes('account:read')),
      };
    },
    async status() {
      live();
      const frameStatus = await frame.status();
      return {
        available, reason, connected: REQUEST_STATES.includes(frameStatus.state), frame: frameStatus, created: frame.created,
        budget: { caps: budget.caps, spent: budget.spent() },
      };
    },
    /** From a user action, after the consent dialog. Creates the frame on first use. */
    async connect({ consented } = {}) {
      live();
      if (!available) throw unavailable();
      if (consented !== true) throw new ServiceError('consent', 'Review where requests go and allow them first.');
      // Explicit old frame URLs keep their original protocol; never silently try another route.
      if (services.dba.frame === LEGACY_DBA_FRAME || services.notjustme) return frame.connect(servicesGrants(services), config.name);
      return frame.connectManifest(manifest());
    },
    /** Last balance each site reported on an ordinary reply; free, may be stale or absent. */
    balances() {
      live();
      return balances.lastKnown();
    },
    /** One metered account-summary read; needs that site's `account:read`. */
    balance(service, options) {
      live();
      if (!available) return Promise.reject(unavailable());
      return balances.read(service, options);
    },
    disconnect() { frame.disconnect(); },
    async forget() {
      live();
      if (!available) throw unavailable();
      return frame.forget();
    },
    quote(operation, ...args) {
      live();
      if (typeof operation === 'string' && operation.startsWith('cronly.') && cronly) return cronly.quote(operation, ...args);
      if (operation === 'subetha.send' && subetha) return subetha.quote(operation, ...args);
      if (operation === 'subetha.push.enable' && push) return push.quote(...args);
      if (typeof operation === 'string' && operation.startsWith('hashbin.') && hashbin) return hashbin.quote(operation, ...args);
      return Promise.reject(new ServiceError('invalid', 'Unknown or disabled paid operation.'));
    },
    destroy() {
      destroyed = true;
      pending?.destroy();
      frame.destroy();
      registerServices(null, document);
    },
  };
  const frozen = Object.freeze(client);
  registerServices(frozen, document);
  return frozen;
}
