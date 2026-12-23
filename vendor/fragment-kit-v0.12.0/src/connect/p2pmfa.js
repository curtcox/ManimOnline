import { isCID } from '../core/cid.js';
import { LINK_SIGNATURE } from '../core/url-state.js';

export const P2PMFA_ORIGIN = 'https://app.p2pmfa.org';
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
/** P2PMFA accepts only the full 94-character CID (documents over 64 bytes), never one that embeds its content. */
export const p2pmfaCID = value => isCID(value) && value.length === 94;
function cidOf(value) {
  if (!p2pmfaCID(value)) fail('invalid', 'P2PMFA can check only a HashBin CID of a document over 64 bytes.');
  return value;
}
function tokenOf(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!LINK_SIGNATURE.test(token)) fail('invalid', 'That is not a P2PMFA link signature.');
  return token;
}

/**
 * Links out to app.p2pmfa.org, from a click, in a new tab. The kit never holds pair keys, never verifies a signature and
 * never shows a result: checks and verification happen on app.p2pmfa.org. The URLs carry only a CID and, for
 * verification, the link's token: no name, code, document text or setting. Loading a link calls none of this.
 */
export function createP2pmfaHandoffs({ config, window = globalThis.window }) {
  const flags = config?.p2pmfa ?? { check: false, signedLinks: false };
  const origin = flags.origin ?? P2PMFA_ORIGIN;
  const need = flag => {
    if (!flags[flag]) fail('unavailable', `P2PMFA ${flag === 'check' ? 'checks are' : 'signed links are'} not enabled for this app.`);
  };
  const route = (path, params) => `${origin}/#/${path}?${new URLSearchParams(params)}`;
  const openTab = url => {
    window.open(url, '_blank', 'noopener,noreferrer');
    return url;
  };
  let signing = null;
  return Object.freeze({
    origin,
    enabled: Object.freeze({ check: flags.check === true, signedLinks: flags.signedLinks === true }),
    /** "Check who sent this": P2PMFA's request-bound check for this CID (its FK1, `#/check?cid=`). */
    check(cid) {
      need('check');
      return openTab(route('check', { cid: cidOf(cid) }));
    },
    /** "Verify in P2PMFA" for a signed link's token (*needs* P2PMFA FK2). */
    verify(cid, token) {
      need('signedLinks');
      return openTab(route('verify-link', { cid: cidOf(cid), token: tokenOf(token) }));
    },
    /**
     * Asks P2PMFA to sign a link to `cid` for one paired recipient (P2PMFA FK2, `spec/link-v1.md`). The user copies the
     * token there and pastes it here (`pasteToken`). app.p2pmfa.org sends COOP `same-origin`, which severs the opener
     * (the tab looks closed at once), so the kit does not watch the tab; a `{source:'p2pmfa', type:'link-token', cid,
     * token}` message from exactly that tab and origin is still accepted should P2PMFA ever allow one. Resolves with the
     * token; rejects `aborted` when `signal` aborts or a newer `sign` replaces it.
     * No kit writes a signed link yet: `build({signature})` throws until every consumer reads them.
     */
    sign(cid, { signal } = {}) {
      need('signedLinks');
      cidOf(cid);
      if (signal?.aborted) return Promise.reject(Object.assign(new Error('Signing was cancelled.'), { code: 'aborted' }));
      signing?.reject(Object.assign(new Error('Replaced by a newer signing request.'), { code: 'aborted' }));
      const tab = window.open(route('sign-link', { cid }), '_blank');
      if (!tab) return Promise.reject(Object.assign(new Error('The browser blocked the P2PMFA tab. Allow pop-ups for this site and try again.'),
        { code: 'blocked' }));
      return new Promise((resolve, reject) => {
        const onAbort = () => signing?.reject(Object.assign(new Error('Signing was cancelled.'), { code: 'aborted' }));
        const done = () => {
          window.removeEventListener('message', onMessage);
          signal?.removeEventListener('abort', onAbort);
          signing = null;
        };
        const onMessage = event => {
          if (event.origin !== origin || event.source !== tab) return;
          const data = event.data;
          if (!data || typeof data !== 'object' || data.source !== 'p2pmfa' || data.type !== 'link-token' || data.cid !== cid) return;
          if (typeof data.token !== 'string' || !LINK_SIGNATURE.test(data.token)) return;
          done();
          resolve(data.token);
        };
        signing = { cid, resolve: token => {
          done();
          resolve(token);
        }, reject: error => {
          done();
          reject(error);
        } };
        window.addEventListener('message', onMessage);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    /** A token the user copied from P2PMFA; completes a waiting `sign`. Returns the token. */
    pasteToken(text) {
      need('signedLinks');
      const token = tokenOf(text);
      signing?.resolve(token);
      return token;
    },
  });
}
