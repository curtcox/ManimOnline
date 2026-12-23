import { ServiceError } from './errors.js';

const QUOTE_TTL = 10 * 60 * 1000;
/**
 * Quote-then-confirm guard. A paid call needs a quote for the same operation and
 * arguments, a `confirmedCost` of at least the quoted amount, and a budget
 * reservation of that amount before anything is sent. The ledger is a guard;
 * the DBA grant's spend limit and each service's own caps enforce.
 */
export function createPaid({ budget, pending = null, now = () => Date.now() }) {
  const quotes = new Map();
  const key = (operation, args) => operation + '\n' + JSON.stringify(args);
  function reserve(cost) {
    try {
      return budget.reserve(cost, { id: true });
    } catch (error) { throw new ServiceError('budget', 'Services budget reached. Increase the cap or wait for it to reset.', { cause: error }); }
  }
  return Object.freeze({
    /** `extra` may carry the site's J8 `sufficient` flag and `balance` (USD), shown before confirmation. */
    remember(operation, args, cost, { sufficient = null, balance = null, ...extra } = {}) {
      if (!Number.isFinite(cost) || cost < 0) throw new ServiceError('invalid_response', 'The service did not return a price.');
      if (quotes.size > 256) quotes.delete(quotes.keys().next().value);
      quotes.set(key(operation, args), { cost, at: now() });
      return Object.freeze({
        operation, cost, currency: 'USD', ...(typeof sufficient === 'boolean' ? { sufficient } : {}),
        ...(Number.isFinite(balance) ? { balance } : {}), ...extra,
      });
    },
    /**
     * Must be called before any await in the paid method, so the reservation precedes the request.
     * With `{pending: id}` it returns the reservation a gate is holding instead (resuming needs no new quote).
     * The reservation carries the call's idempotency key and is passed to the transport as `paid`.
     */
    reserve(operation, args, confirmedCost, { pending: held } = {}) {
      if (held !== undefined) {
        if (!pending) throw new ServiceError('invalid', 'There is no such waiting request.');
        return pending.claim(held, operation, args);
      }
      const quote = quotes.get(key(operation, args));
      if (!quote || now() - quote.at > QUOTE_TTL) throw new ServiceError('quote_required', 'Get a price quote first, then confirm it.');
      if (typeof confirmedCost !== 'number' || !Number.isFinite(confirmedCost) || confirmedCost < quote.cost - 1e-12)
        throw new ServiceError('quote_required', 'Confirm at least the quoted price before sending.');
      const reservation = reserve(confirmedCost);
      quotes.delete(key(operation, args));
      let settled = false;
      return Object.freeze({ operation, args, confirmed: confirmedCost, key: crypto.randomUUID(), budgetId: reservation.id, resuming: false,
        settle(actual) {
          if (!settled && actual !== null && actual !== undefined) {
            settled = true;
            reservation.settle(actual);
          }
        } });
    },
    /** Sends what `reservation` pays for. A failure that says what it cost settles it. */
    async attempt(reservation, send) {
      try {
        return await send();
      } catch (error) {
        if (error instanceof ServiceError && error.cost !== undefined) reservation.settle(error.cost);
        throw error;
      }
    },
    /** Reads are not quoted; a cost they report is still recorded. */
    record(cost) {
      if (cost > 0) {
        try {
          budget.reserve(0).settle(cost);
        } catch {}
      }
    },
    /** Wraps a public paid method: a call a gate holds resolves with `{pending: id}` instead of rejecting. */
    gated(method) {
      return async (...args) => {
        try {
          return await method(...args);
        } catch (error) {
          if (error instanceof ServiceError && error.code === 'gate_pending' && typeof error.pending === 'string')
            return Object.freeze({ pending: error.pending });
          throw error;
        }
      };
    },
  });
}
