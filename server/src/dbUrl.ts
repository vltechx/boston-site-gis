/**
 * Checks on the Postgres connection string, so a malformed DATABASE_URL fails with a message that
 * says what is wrong without ever repeating the URL (which carries the password).
 */

/** Returns what is wrong with a connection string, or null if its shape is fine. Never echoes it. */
export function databaseUrlProblem(raw: string): string | null {
  const url = raw.trim();
  if (!/^postgres(ql)?:\/\//.test(url)) {
    return 'it must start with postgres:// or postgresql://';
  }
  if (url.indexOf('://') !== url.lastIndexOf('://')) {
    return 'it holds more than one connection string (paste a single postgres://user:password@host/db URL)';
  }
  const afterScheme = url.slice(url.indexOf('://') + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (afterScheme.lastIndexOf('@') > authority.length) {
    return "the user name or password contains an unencoded '/', '?' or '#' (URL-encode it: %2F, %3F, %23)";
  }
  if (authority.split('@').length > 2) {
    return "the user name or password contains an unencoded '@' (URL-encode it as %40)";
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'it is not a valid URL';
  }
  if (!parsed.hostname) return 'it has no host name';
  if (parsed.hostname.includes('...') || /[<>]/.test(url)) {
    return 'it still contains a placeholder such as "ep-..." or "<...>" (use the real host and password)';
  }
  return null;
}

/** Removes the password (raw and decoded) and any echoed value from an error message. */
export function redactDatabaseError(message: string, raw: string): string {
  let out = message;
  const userinfo = raw.slice(raw.indexOf('://') + 3, raw.lastIndexOf('@'));
  const password = userinfo.includes(':') ? userinfo.slice(userinfo.indexOf(':') + 1) : '';
  if (password) {
    let decoded = password;
    try {
      decoded = decodeURIComponent(password);
    } catch {
      // keep the raw form only
    }
    for (const secret of new Set([password, decoded])) out = out.split(secret).join('****');
  }
  return out
    .replace(/postgres(ql)?:\/\/[^\s'"]*/g, 'postgres://****')
    .replace(/Received '.*'/g, "Received '****'");
}
