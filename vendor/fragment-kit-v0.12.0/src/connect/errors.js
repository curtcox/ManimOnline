/** Typed services error. Messages are fixed kit text; they never echo a response body. */
export class ServiceError extends Error {
  constructor(code, message, { service, status, cause } = {}) {
    super(message, { cause });
    this.name = 'ServiceError';
    this.code = code;
    if (service !== undefined) this.service = service;
    if (status !== undefined) this.status = status;
  }
}
export const SERVICE_NAMES = Object.freeze({ cronly: 'cronly', subetha: 'subetha', hashbin: 'HashBin', dba: 'devicebasedauth.org' });
/** The hosts fixed kit text names by default; `hostText` swaps in the configured ones. */
export const DEFAULT_HOSTS = Object.freeze({
  dba: 'devicebasedauth.org', cronly: 'cronly.org', subetha: 'subetha.us', hashbin: 'hashbin.org', notjustme: 'notjustme.us',
});
const DEFAULT_HOST_TEXT = new RegExp(`(?<![\\w.-])(${Object.values(DEFAULT_HOSTS).map(h => h.replace(/\./g, '\\.')).join('|')})(?![\\w-])`, 'g');
/** Name the configured hosts (`{dba, cronly, subetha, hashbin, notjustme}`) in fixed text, in one pass. */
export function hostText(message, hosts) {
  if (!hosts) return message;
  return message.replace(DEFAULT_HOST_TEXT, host => hosts[Object.keys(DEFAULT_HOSTS).find(key => DEFAULT_HOSTS[key] === host)] ?? host);
}
