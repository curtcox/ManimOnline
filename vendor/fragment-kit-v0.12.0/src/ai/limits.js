import { KIB, MIB } from '../core/limits.js';

/** One model call, wherever it runs. */
export const CALL_TIMEOUT_MS = 120_000;
/** Output tokens asked for unless the app says otherwise; every estimate and call must agree on it. */
export const DEFAULT_MAX_TOKENS = 2048;
/** Models in a catalog, samples to choose from, results in a report. */
export const MAX_LIST_ITEMS = 10_000;
/** An evaluation suite or report, or a model manifest. */
export const MAX_DATA_BYTES = MIB;
/** A small settings file or one cached result. */
export const MAX_SETTINGS_BYTES = 64 * KIB;
/** An API key or an authorization code. */
export const MAX_SECRET_CHARS = 8 * KIB;
/** A model reference, or one short field of a report. */
export const MAX_FIELD_CHARS = 2 * KIB;
