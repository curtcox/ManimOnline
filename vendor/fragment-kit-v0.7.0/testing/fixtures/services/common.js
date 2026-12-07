/** Shared helpers for the fake services. Test fixtures only: never deploy. */
export const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
/** Verifies what the fake frame adds; a request without the frame's credential and proof is refused. */
export function authorize(request, auth) {
  const header = request.headers.get('authorization') ?? '';
  if (!auth?.credential || header !== `DBA ${auth.credential}` || !request.headers.get('dpop')) return { error: json({ error: 'unauthorized', code: 'unauthorized' }, 401) };
  return { grant: audience => auth.grants.find(g => g.audience === audience) };
}
export const allows = (grant, action) => Boolean(grant?.actions.includes(action));
/** cronly `job:<prefix>*` style resources and subetha `@me/<prefix>_*` topics. */
export function matches(resources, value) {
  if (!resources) return true;
  return resources.some(resource => resource.endsWith('*') ? value.startsWith(resource.slice(0, -1)) : value === resource);
}
