/** Typed services error. Messages are fixed kit text; they never echo a response body. */
export class ServiceError extends Error {
  constructor(code, message, { service, status, cause } = {}) {
    super(message, { cause });
    this.name = 'ServiceError'; this.code = code;
    if (service !== undefined) this.service = service;
    if (status !== undefined) this.status = status;
  }
}
export const SERVICE_NAMES = Object.freeze({ cronly: 'cronly', subetha: 'subetha', hashbin: 'HashBin', dba: 'devicebasedauth.org' });
