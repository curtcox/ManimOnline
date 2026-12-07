import { ServiceError } from './errors.js';
import { costOf, usd } from './transport.js';

/** Each site's devicebasedauth.org account summary (`account:read`), the J8 common shape. */
export const SUMMARY_PATHS = Object.freeze({ cronly: '/api/dba/summary', subetha: '/v1/dba/summary', hashbin: '/api/dba/summary' });
const STATUS = ['active', 'frozen', 'paused'];
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/**
 * Balances. `lastKnown()` is free: sites report `X-Balance-Microdollars` on paid and metered replies and the
 * transport remembers it. `read(service)` is one metered summary request and needs that site's `account:read`.
 */
export function createBalances({ transport, paid, allowed, now = () => Date.now() }) {
  const known = new Map();
  return Object.freeze({
    /** Called by the transport for each reply that carries a balance. */
    observe(service, balance) { if (Number.isFinite(balance)) known.set(service, Object.freeze({ balance, at: now() })); },
    lastKnown() { return Object.freeze(Object.fromEntries(known)); },
    async read(service, { signal } = {}) {
      if (!Object.hasOwn(SUMMARY_PATHS, service) || !allowed.includes(service)) throw new ServiceError('forbidden_action', `This app did not ask to read the ${service} account balance.`, { service });
      let result;
      try { result = await transport.send({ service, path: SUMMARY_PATHS[service], signal }); }
      catch (error) { if (error instanceof ServiceError && error.cost) paid.record(error.cost); throw error; }
      const json = result.json;
      paid.record(costOf(result.headers, json));
      if (!plain(json) || usd(json.balance_microdollars) === null) throw new ServiceError('invalid_response', `${service} sent an invalid account summary.`, { service });
      const caps = plain(json.caps) ? json.caps : {};
      const summary = Object.freeze({ service, balance: usd(json.balance_microdollars), held: usd(json.held_microdollars) ?? 0, spentToday: usd(json.spent_today_microdollars), spentMonth: usd(json.spent_month_microdollars),
        caps: Object.freeze({ day: usd(caps.daily_microdollars), month: usd(caps.monthly_microdollars) }), status: STATUS.includes(json.status) ? json.status : 'unknown',
        asOf: typeof json.as_of === 'string' && json.as_of.length <= 40 ? json.as_of : null });
      known.set(service, Object.freeze({ balance: summary.balance, at: now() }));
      return summary;
    },
  });
}
