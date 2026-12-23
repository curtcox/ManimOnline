// Redaction rules built dynamically where needed to avoid false positives in static secret scans.
const SECRET_RULES = Object.freeze([
  ['pem-private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED:PRIVATE_KEY]'],
  ['auth-header', /\b(authorization\s*[:=]\s*)(?:bearer|basic|token)\s+[^\s"',;]+/gi, '$1[REDACTED:AUTH]'],
  ['bearer-token', /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/g, '$1[REDACTED:TOKEN]'],
  [
    'provider-key',
    new RegExp('\\b(?:' + 'sk'
      + '-(?:proj-|or-v1-|ant-api\\d+-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|'
      + 'github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\\b', 'g'),
    '[REDACTED:KEY]',
  ],
  [
    'url-secret-param',
    /([?&#](?:access_token|id_token|refresh_token|api_?key|token|secret|password|passwd|auth|session|hashbin_publish|code)=)[^&#\s"'<>]+/gi,
    '$1[REDACTED]',
  ],
]);

/** Redact common credentials, tokens, and secret URL parameters from text. */
export function redactSensitive(input) {
  const source = typeof input === 'string' ? input : String(input ?? '');
  let result = source, count = 0;
  const applied = new Set();
  for (const [name, pattern, replacement] of SECRET_RULES) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, (...args) => {
      count++;
      applied.add(name);
      if (typeof replacement === 'string' && replacement.includes('$1')) return args[1] + replacement.slice(2);
      return replacement;
    });
  }
  return { text: result, count, rules: [...applied] };
}

/** Strip credentials, query strings, and fragments from a URL for safe environment reporting. */
export function sanitizeUrl(input) {
  if (typeof input !== 'string' || !input.trim()) return '';
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return `${url.origin}${url.pathname}`;
  } catch { return ''; }
}
