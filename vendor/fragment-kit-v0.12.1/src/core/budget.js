import { ID, keys, number, parseData } from './validate.js';
import { MIB } from './limits.js';

const MAX_RECORDS = 10_000;

/** A spending ledger with caps per day, month and in all. Costs are held before a paid call and settled after it. */
export function createBudget({ total = 0, day = total, month = total, storage, now = () => new Date(), key = 'ai:budget', label = 'AI' } = {}) {
  const caps = { total, day, month };
  Object.values(caps).forEach(n => number(n, 'budget'));
  let records = [];
  if (storage) {
    const raw = storage.getItem(key);
    if (raw !== null) {
      const parsed = parseData(raw, MIB);
      if (!Array.isArray(parsed) || parsed.length > MAX_RECORDS) throw new Error(`Invalid ${label} budget ledger.`);
      records = parsed.map(r => {
        keys(r, ['date', 'cost', 'id'], 'ledger');
        if (r.id !== undefined && (typeof r.id !== 'string' || !ID.test(r.id))) throw new Error('Invalid ledger id.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new Error('Invalid ledger date.');
        number(r.cost, 'ledger cost');
        return r;
      });
    }
  }
  const persist = () => {
    if (storage) storage.setItem(key, JSON.stringify(records));
  };
  const date = () => now().toISOString().slice(0, 10);
  const spent = () =>
    Object.fromEntries(Object.keys(caps).map(period =>
      [
        period,
        records.filter(r => period === 'total' || r.date.slice(0, period === 'day' ? 10 : 7) === date().slice(0, period === 'day' ? 10 : 7)).reduce((n,
          r) => n + r.cost, 0),
      ]));
  return Object.freeze({ get caps() {
    return Object.freeze({ ...caps });
  }, spent,
    configure(next) {
      keys(next, ['total', 'day', 'month'], 'budget');
      for (const period of Object.keys(caps)) number(next[period], 'budget');
      Object.assign(caps, next);
    },
    /**
     * Holds `cost` until settled. With `{id:true}` the record gets a stable id, so a later page load can
     * settle it with `adjust(id, actual)` (services keep a gated call's reservation across reloads).
     */
    reserve(cost, { id: withId = false } = {}) {
      number(cost, 'estimated cost');
      if (records.length >= MAX_RECORDS) throw new Error(`${label} budget ledger is full. Export it before starting another ledger.`);
      const used = spent();
      if (Object.keys(caps).some(p => used[p] + cost > caps[p] + 1e-12)) throw new Error(`${label} budget reached. Increase the cap or wait for it to reset.`);
      const record = { date: date(), cost, ...(withId ? { id: crypto.randomUUID().replaceAll('-', '') } : {}) };
      records.push(record);
      try {
        persist();
      } catch (error) {
        records.pop();
        throw error;
      }
      let settled = false;
      return { id: record.id ?? null, settle(actual) {
        if (settled) throw new Error('Budget reservation already settled.');
        number(actual, 'actual cost');
        // Retain the conservative reservation if persistence fails.
        const previous = record.cost;
        record.cost = actual;
        try {
          persist();
          settled = true;
        } catch (error) {
          record.cost = previous;
          throw error;
        }
      } };
    },
    /** Sets the cost of a reservation made with `{id:true}`, including one from an earlier page load. */
    adjust(id, actual) {
      number(actual, 'actual cost');
      const record = records.find(r => r.id === id);
      if (!record) throw new Error(`Unknown ${label} budget reservation.`);
      const previous = record.cost;
      record.cost = actual;
      try {
        persist();
      } catch (error) {
        record.cost = previous;
        throw error;
      }
    },
  });
}
