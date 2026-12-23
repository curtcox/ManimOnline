import { ServiceError, SERVICE_NAMES } from './errors.js';
import { costOf } from './transport.js';

/** Untrusted text at most `max` characters long, or null when it is not text. */
export const clipText = (value, max) => typeof value === 'string' ? (value.length > max ? value.slice(0, max) + '…' : value) : null;
/** Throws the error for an argument the app got wrong: `Invalid <what>.` */
export const invalidInput = service => what => {
  throw new ServiceError('invalid', `Invalid ${what}.`, { service });
};

/** What every service client does the same way: check the app's declared actions, and send free or metered requests. */
export function createServiceCalls({ service, config, transport, paid, cost = result => costOf(result.headers, result.json) }) {
  /** Reads are metered; their cost (even on failure) is recorded in the ledger. */
  async function send(request) {
    try {
      const result = await transport.send({ service, ...request });
      paid.record(cost(result));
      return result;
    } catch (error) {
      if (error instanceof ServiceError && error.cost) paid.record(error.cost);
      throw error;
    }
  }
  return {
    can(action) {
      if (!config.actions.includes(action))
        throw new ServiceError('forbidden_action', `This app did not ask for ${SERVICE_NAMES[service]} ${action} access.`, { service });
    },
    send,
    /** `send`, resolving with the reply's JSON (an empty object when there is none). */
    call: async request => (await send(request)).json ?? {},
  };
}
