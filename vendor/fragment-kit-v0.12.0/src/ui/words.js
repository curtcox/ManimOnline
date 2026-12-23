/** `3 revisions`, `1 revision`. */
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A date and time as the reader's browser writes them; a value that is not a date stays as it is. */
export function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}
