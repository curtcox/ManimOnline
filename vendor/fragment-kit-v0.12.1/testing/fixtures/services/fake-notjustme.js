/**
 * Fake notjustme.us vault for the kit's tests: the request routes a kit app may use through the
 * devicebasedauth.org frame, shaped like not-just-me `src/vault/service.js` and `secret.js`
 * (`GET/POST /api/v1/secrets/:id/requests`, `GET …/requests/:digest`, `POST …/:digest/cancel`).
 * It honours `secret:<id>` grant resources as notjustme.us is asked to (its STATUS K3).
 * Test fixture only: never deploy.
 */
import { json, authorize, allows } from './common.js';

const SECRET_ID = /^sec_[0-9a-f]{20}$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const KEY = /^04[0-9a-f]{128}$/;
const FINAL = ['released', 'rehearsed', 'cancelled', 'vetoed', 'denied', 'expired'];

export function createFakeNotjustme({ now = () => Math.floor(Date.now() / 1000) } = {}) {
  const secrets = new Map();
  const state = { secrets, requests: [], opened: [] };
  const error = (status, code, message) => json({ error: message ?? code, code }, status);
  const randomDigest = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  function view(r) {
    return { request: { format: 'notjustme-request/1', secret: r.secret, procedure_version: 1, kind: r.kind, purpose: r.purpose, requester: 'p_me', requester_device: 'dev', ephemeral_key: r.key, opened_at: r.opened, nonce: '00' },
      digest: r.digest, matching_number: r.matching, state: r.state, expires_at: r.opened + 72 * 3600, approved: r.approved,
      failures: FINAL.includes(r.state) || r.state === 'ready' ? [] : [{ requirement: 'people', code: 'approvals', message: r.missing }],
      answers: [], released_by: [], description: 'Any two of Ann, Bo and Cy', me: 'p_me', my_shares: [] };
  }
  const summary = r => ({ digest: r.digest, requester: 'p_me', kind: r.kind, purpose: r.purpose, opened_at: r.opened, state: r.state, expires_at: r.opened + 72 * 3600, my_answer: null });
  return Object.assign(state, {
    /** Test setup: a secret this account can request. `kinds` as in the vault's KINDS_BY_TYPE. */
    addSecret(id, { kinds = ['reveal', 'drill', 'change', 'rotate', 'destroy'] } = {}) { secrets.set(id, { id, kinds, requests: new Map() }); },
    /** Test hook: approvers, a veto or time moving the request on. */
    setState(id, digest, next, { approved = [], missing } = {}) { const r = secrets.get(id)?.requests.get(digest); if (r) { r.state = next; r.approved = approved; if (missing) r.missing = missing; } },
    async handle(request, auth) {
      const checked = authorize(request, auth);
      if (checked.error) return checked.error;
      const url = new URL(request.url), method = request.method;
      state.requests.push({ method, path: url.pathname, idempotency: request.headers.get('idempotency-key') });
      const grant = checked.grant('notjustme.us');
      if (!allows(grant, 'notjustme:request')) return error(403, 'forbidden', 'This credential cannot request secrets');
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length < 5 || parts[0] !== 'api' || parts[1] !== 'v1' || parts[2] !== 'secrets' || parts[4] !== 'requests') return error(404, 'not_found', 'No such route');
      const id = parts[3];
      if (!SECRET_ID.test(id)) return error(404, 'not_found', 'No such secret');
      if (grant.resources && !grant.resources.includes(`secret:${id}`)) return error(403, 'forbidden', 'This credential cannot request that secret');
      const secret = secrets.get(id);
      if (!secret) return error(404, 'not_found', 'No such secret');
      if (parts.length === 5 && method === 'GET') return json({ requests: [...secret.requests.values()].sort((a, b) => b.opened - a.opened).map(summary) });
      if (parts.length === 5 && method === 'POST') {
        let body; try { body = await request.json(); } catch { return error(400, 'bad_json', 'The body is not JSON'); }
        if (!secret.kinds.includes(body.kind)) return error(400, 'bad_kind', `Requests for this secret may ${secret.kinds.join(', ')}`);
        if (typeof body.purpose !== 'string' || body.purpose.length > 500 || !KEY.test(body.ephemeral_key ?? '') || Object.keys(body).some(k => !['kind', 'purpose', 'ephemeral_key'].includes(k))) return error(400, 'bad_request', 'The request is not valid');
        const open = [...secret.requests.values()].filter(r => !FINAL.includes(r.state)).length;
        if (open >= 3) return error(429, 'too_many_requests', 'You already have 3 open requests for this secret; finish or cancel one first');
        const r = { secret: id, digest: randomDigest(), kind: body.kind, purpose: body.purpose.trim(), key: body.ephemeral_key, opened: now(), state: 'open', approved: [], missing: 'Needs 2 more approvals', matching: String(Math.floor(Math.random() * 90) + 10) };
        secret.requests.set(r.digest, r); state.opened.push(r);
        return json(view(r));
      }
      const digest = parts[5];
      if (!DIGEST.test(digest ?? '') || !secret.requests.has(digest)) return error(404, 'not_found', 'No such request');
      const r = secret.requests.get(digest);
      if (parts.length === 6 && method === 'GET') return json(view(r));
      if (parts.length === 7 && parts[6] === 'cancel' && method === 'POST') {
        if (FINAL.includes(r.state)) return error(409, 'final', 'The request has ended');
        r.state = 'cancelled'; return json(view(r));
      }
      return error(405, 'method_not_allowed', 'Method not allowed');
    },
  });
}
