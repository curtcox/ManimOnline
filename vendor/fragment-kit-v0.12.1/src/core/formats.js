// The names of everything the kit writes to a file, a link or another window. Add a name here, then use it.

/** The `format` field of each kind of JSON document. */
export const FORMATS = Object.freeze({
  library: 'fragment-kit-library',
  report: 'fragment-kit-report',
  reportSubmission: 'fragment-kit-report-submission',
  model: 'fragment-kit-model',
  evalSuite: 'fragment-kit-eval-suite',
  evalReport: 'fragment-kit-eval-report',
});
/**
 * The `type` of each message between windows and workers. `src/offline/sw-push.js` is a classic worker script and
 * cannot import, so it repeats the push names; the structure check compares them with these.
 */
export const MESSAGE_TYPES = Object.freeze({
  pushOpen: 'fragment-kit-push-open',
  pushPending: 'fragment-kit-push-pending',
  aiOauth: 'fragment-kit-ai-oauth',
  aiHostCredentials: 'fragment-kit-ai-host-credentials',
});
