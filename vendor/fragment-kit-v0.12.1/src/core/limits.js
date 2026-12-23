// Limits used in more than one place. A limit with one use stays, named, beside it.
export const KIB = 1024;
export const MIB = 1024 * KIB;
/** The longest URL the kit builds or accepts where another party must handle it. */
export const MAX_URL_CHARS = 2048;
/** The largest image file read for a screenshot or a QR code. */
export const MAX_IMAGE_BYTES = 20 * MIB;
