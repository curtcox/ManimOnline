import { ServiceError } from './errors.js';
import { NAMESPACE } from './config.js';

/**
 * Maps app short names to full service names and back. A short name is `name`
 * (first declared namespace) or `namespace:name`. Separators that never occur
 * inside a namespace (`--` for cronly, `_` for subetha) keep `pages` from
 * matching `pages-pro`. Anything outside the declared namespaces is refused
 * before a request is made.
 */
export function createNames({ service, namespaces, separator, full: fullGrammar, maxLength = 64 }) {
  const whole = namespaces[0] === '*';
  const refuse = () => {
    throw new ServiceError('namespace', `That ${service} name is outside this app's namespaces.`, { service });
  };
  function qualify(value) {
    if (typeof value !== 'string' || value.length > 128) refuse();
    const colon = value.indexOf(':');
    const namespace = colon < 0 ? namespaces[0] : value.slice(0, colon), name = colon < 0 ? value : value.slice(colon + 1);
    if (!namespaces.includes(namespace)) refuse();
    if (whole) {
      if (!fullGrammar.test(name) || name.length > maxLength) refuse();
      return { namespace, name, full: name };
    }
    if (!NAMESPACE.test(name)) refuse();
    const full = namespace + separator + name;
    if (full.length > maxLength || !fullGrammar.test(full)) refuse();
    return { namespace, name: namespace === namespaces[0] ? name : `${namespace}:${name}`, full };
  }
  /** Returns null for full names outside the declared namespaces (servers should never send them). */
  function parse(full) {
    if (typeof full !== 'string' || full.length > maxLength || !fullGrammar.test(full)) return null;
    if (whole) return { namespace: '*', name: full, full };
    for (const namespace of namespaces) {
      if (!full.startsWith(namespace + separator)) continue;
      const name = full.slice(namespace.length + separator.length);
      if (NAMESPACE.test(name)) return { namespace, name: namespace === namespaces[0] ? name : `${namespace}:${name}`, full };
    }
    return null;
  }
  return Object.freeze({ qualify, parse, whole, namespaces: Object.freeze([...namespaces]) });
}
