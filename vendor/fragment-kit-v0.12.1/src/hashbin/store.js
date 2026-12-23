import { bytes, bounded, decode64, readResponse, text } from '../core/bytes.js';
import { alias, cid, cidLength, isCID, verify } from '../core/cid.js';
import { createDocuments } from '../core/envelope.js';
import { createStorage } from '../core/storage.js';
import { redirectUri } from '../core/config.js';
import { loadContent } from '../core/content.js';
import { registerStore } from '../core/runtime-context.js';
import { KIB } from '../core/limits.js';

const DETACHED = Object.freeze(['library', 'revision', 'report']);

export class HashBinStore {
  constructor({ config, type, clientId = config?.hashbinClientId, redirectUri: redirect,
    storage, transactionStorage, legacyStorage, fetchSource = (...args) => fetch(...args),
    loadSDK = () => import('../../vendor/hashbin-sdk-v0.7.0.mjs'), timeout = 20000, timers = globalThis }) {
    Object.assign(this, { config, type, clientId, fetchSource, loadSDK, timeout, timers, legacyStorage });
    this.redirectUri = redirect ?? redirectUri(config);
    this.documents = createDocuments(type, config.maxBytes);
    // Publish doesn't need credential persistence. Never give it localStorage as a default.
    this.storage = storage ?? { getItem: () => null, setItem: () => {
      throw new Error('HashBin credentials cannot be stored on this app origin.');
    }, removeItem() {} };
    this.transactionStorage = transactionStorage ?? createStorage({ prefix: config.storagePrefix, kind: 'sessionStorage' });
    registerStore(this);
  }
  async bounded(work) {
    const controller = new AbortController();
    let timer;
    const timedOut = new Promise((_, reject) => {
      timer = this.timers.setTimeout(() => {
        controller.abort();
        reject(new Error('HashBin request timed out. Try again.'));
      }, this.timeout);
    });
    try {
      return await Promise.race([Promise.resolve().then(() => work(controller.signal)), timedOut]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }
  cid(input) { return cid(input, this.config.allowedHosts); }
  alias(input) { return alias(input, { contentHost: new URL(this.bases.contentBase).hostname }); }
  /** The configured HashBin service and 256t content bases (hashbin.org and 256t.us unless the app config says otherwise). */
  get bases() { return this.config.hashbin ?? { serviceBase: 'https://hashbin.org/', contentBase: 'https://256t.us/' }; }
  /** The hosts to name to people: where saves are approved, and where saved bytes are served. */
  get hosts() { return { service: new URL(this.bases.serviceBase).host, content: new URL(this.bases.contentBase).host }; }
  /**
   * The CID for a CID, a saved link, or a HashBin alias (`@name`, `https://256t.us/@name`).
   * Aliases are resolved anonymously at the configured service base, so only global names resolve; the result is a CID to pin.
   */
  async resolve(input) {
    const direct = this.cid(input);
    if (direct) return direct;
    const name = this.alias(input);
    if (!name) throw new Error('Enter a valid HashBin CID, saved link or @name.');
    return this.bounded(async signal => {
      const response = await this.fetchSource(`${this.bases.serviceBase}api/aliases/${name}/resolve`,
        { signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
      if (!response.ok)
        throw new Error({
          404: `HashBin has no name @${name}.`, 410: `The HashBin name @${name} has expired.`,
          451: `The HashBin name @${name} is suspended.`,
        }[response.status] ?? `HashBin name lookup failed (HTTP ${response.status}).`);
      let data;
      try {
        data = JSON.parse(text(await readResponse(response, 4096)));
      } catch { throw new Error('HashBin sent an invalid name lookup.'); }
      if (!isCID(data?.cid)) throw new Error('HashBin sent an invalid name lookup.');
      return data.cid;
    });
  }
  async load(input) {
    const value = this.cid(input) ?? (this.alias(input) ? await this.resolve(input) : null);
    if (!value) throw new Error('Enter a valid HashBin CID or saved link.');
    const length = cidLength(value);
    if (length > this.config.maxBytes) throw new Error('Saved source exceeds the 5 MiB limit.');
    return this.bounded(async signal => {
      const content = await loadContent(value, {
        maxBytes: this.config.maxBytes, fetchSource: this.fetchSource, signal, selfHosted: this.config.selfHosted,
        contentBase: this.bases.contentBase,
      });
      return this.documents.parse(text(content));
    });
  }
  async init() {
    if (this.client) return this.client;
    if (!this.clientId) throw new Error('HashBin saving needs a registered client ID.');
    if (!this.initializing) this.initializing = this.bounded(async () => {
      const { HashBinClient } = await this.loadSDK();
      return new HashBinClient({ clientId: this.clientId, redirectUri: this.redirectUri,
        baseUrl: this.bases.serviceBase.replace(/\/$/, ''), contentBaseUrl: this.bases.contentBase.replace(/\/$/, ''), storage: this.storage,
        transactionStorage: this.transactionStorage, fetch: this.fetchSource,
        ...(this.config.selfHosted ? { selfHosted: this.config.selfHosted } : {}) });
    }).then(client => (this.client = client)).finally(() => { this.initializing = null; });
    return this.initializing;
  }
  /**
   * Deliberately not async: SDK opens window.open before returning its promise.
   * Detached kinds ('library' exports, individual 'revision's) publish bytes other than the
   * editor document. They need their CID computed beforehand, and redirects restore `snapshot`.
   */
  publish(payload, snapshot, { kind = 'document', cid: expected, fileName, contentType } = {}) {
    if (!this.client) return Promise.reject(new Error('HashBin is still loading. Try again.'));
    const detached = DETACHED.includes(kind);
    if (kind !== 'document' && !detached) return Promise.reject(new Error('Unknown HashBin publish kind.'));
    if (detached && !isCID(expected)) return Promise.reject(new Error('Prepare this save again.'));
    bounded(payload, this.config.maxBytes);
    return this.client.publish(payload, { contentType: contentType ?? this.type.contentType ?? 'application/json',
      fileName: fileName ?? this.type.fileName ?? 'document.json',
      clientState: detached ? { kind, cid: expected, snapshot } : { snapshot } }).then(async result => {
      if (result.redirected) return result;
      await verify(result.cid, bytes(payload));
      if (detached && result.cid !== expected) throw new Error('HashBin content does not match its CID.');
      return detached ? { ...result, kind } : result;
    }, error => { throw Object.assign(new Error(this.message(error), { cause: error }), this.expected(error) ? { expected: true } : {}); });
  }
  /** Ways a save ends that are the reader's choice or explained by the message, not a fault. */
  expected(error) {
    return error.code === 'popup_severed' || ['access_denied', 'Publish window closed.', 'Publish approval timed out.'].includes(error.message);
  }
  message(error) {
    if (error.message === 'access_denied') return 'The save was cancelled on HashBin.';
    if (error.message === 'Publish window closed.') return 'The HashBin window was closed before the save was approved.';
    if (error.code === 'popup_severed')
      return 'The HashBin window lost its connection to this page, usually because of the page\'s Cross-Origin-Opener-Policy.';
    if (error.message === 'Publish approval timed out.') return 'The save was not approved on HashBin in time. Try again.';
    return error.message;
  }
  async published(hash) {
    const params = new URLSearchParams(hash.replace(/^#/, ''));
    if (!params.has('hashbin_publish')) return null;
    let snapshot, original, kind = 'document';
    const checkedSnapshot = value => {
      if (!value) return value;
      const normalized = this.documents.normalize(value);
      // Detached publishes carry the editor snapshot separately from the published bytes.
      if (kind === 'document' && original && JSON.stringify(this.documents.parse(text(original))) !== JSON.stringify(normalized))
        throw new Error('Publish snapshot does not match saved content.');
      return value;
    };
    const kindOf = state => DETACHED.includes(state?.kind) ? state.kind : 'document';
    const tagged = result => kind === 'document' ? result : { ...result, kind };
    try {
      const client = await this.init();
      // The pinned SDK consumes this transaction during its callback. Capture its
      // bounded original bytes first: older consumers serialized envelope keys in
      // a different order, so reserializing their snapshot changes the CID.
      const raw = this.transactionStorage.getItem(`hashbin:publish:${this.clientId}:${params.get('hashbin_publish')}`);
      if (raw != null) {
        bounded(raw, this.config.maxBytes * 3 + 64 * KIB);
        const transaction = JSON.parse(raw);
        if (typeof transaction.bytes === 'string') original = decode64(transaction.bytes, this.config.maxBytes);
        else if (isCID(transaction.cid) && cidLength(transaction.cid) <= 64) original = decode64(transaction.cid.slice(8), this.config.maxBytes);
      }
      const { cid, clientState } = await client.handlePublishCallback({ hash });
      snapshot = clientState?.snapshot;
      kind = kindOf(clientState);
      if (!isCID(cid)) throw new Error('HashBin returned an invalid CID.');
      if (kind !== 'document' && cid !== clientState.cid) throw new Error('HashBin content does not match its CID.');
      if (original) await verify(cid, original);
      else if (snapshot && kind === 'document') await verify(cid, bytes(this.documents.serialize(snapshot)));
      return tagged({ cid, snapshot: checkedSnapshot(snapshot) });
    } catch (error) {
      if (error.clientState) kind = kindOf(error.clientState);
      try {
        return tagged({
          error: this.message(error), ...(this.expected(error) ? { expected: true } : {}),
          snapshot: checkedSnapshot(error.clientState?.snapshot ?? snapshot ?? null),
        });
      } catch (invalid) { return tagged({ error: invalid.message, snapshot: null }); }
    }
  }
  async retireLegacyTokens() {
    const key = `hashbin:tokens:${this.clientId}`;
    if (!this.clientId || !this.legacyStorage?.getItem(key)) return false;
    // Give the SDK access solely for revocation, then immediately remove that access.
    await this.bounded(async () => {
      const { HashBinClient } = await this.loadSDK();
      const client = new HashBinClient({ clientId: this.clientId, redirectUri: this.redirectUri,
        storage: this.legacyStorage, transactionStorage: this.transactionStorage, fetch: this.fetchSource });
      await client.disconnect();
    });
    return true;
  }
}
