// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Query-parameter names (case-insensitive substring, plus bare `key`) that carry credentials. */
const CREDENTIAL_PARAM_RE =
  /token|password|passwd|secret|auth|credential|api[-_]?key|access[-_]?key|private[-_]?key|(^|[-_])key([-_]|$)/i;

/** URL-ish token inside free text (git stderr): scheme URL or scp-style `user@host:path`. */
const EMBEDDED_URL_RE = /(?:https?|ssh|git):\/\/[^\s'"`)\]]+|\b[^\s'"`\/@:]+@[^\s'"`\/@:]+:[^\s'"`)\]]+/g;

/** Strip credential-ish query params + fragment from a parsed URL, in place. */
function scrubUrl(url: URL,): string {
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const name of [...url.searchParams.keys(),]) {
    if (CREDENTIAL_PARAM_RE.test(name,)) { url.searchParams.delete(name,); }
  }

  return url.href;
}

/** Redact one URL token; never throws. */
function redactToken(token: string,): string {
  if (token.includes("://",)) {
    try {
      return scrubUrl(new URL(token,),);
    } catch {
      // Best-effort textual strip (userinfo, credential query, fragment).
      // Generic placeholder only if a credential-bearing shape survives:
      // a half-redacted credential is worse than a lost URL.
      let out = token.replace(/^(https?|ssh|git):\/\/[^\/@\s]*@/, "$1://",);
      out = out.split("#",)[0] ?? out;
      const q = out.indexOf("?",);
      if (q !== -1) {
        const head = out.slice(0, q,);
        const kept = out.slice(q + 1,).split("&",).filter((pair,) =>
          !CREDENTIAL_PARAM_RE.test(pair.split("=",)[0] ?? "",)
        );

        out = kept.length === 0 ? head : `${head}?${kept.join("&",)}`;
      }

      const afterScheme = out.slice(out.indexOf("://",) + 3,);
      const authority = afterScheme.split("/",)[0] ?? "";
      const hasUserinfo = authority.includes("@",);
      const hasCredentialQuery = out.includes("?",) && CREDENTIAL_PARAM_RE.test(out.slice(out.indexOf("?",) + 1,),);
      return hasUserinfo || hasCredentialQuery ? "[redacted-remote]" : out;
    }
  }

  const scp = /^[^@\s\/:]+@([^:\s/]+):([\s\S]*)$/.exec(token,);
  if (scp) {
    const path = (scp[2] ?? "").split("#",)[0] ?? "";
    return `${scp[1]}:${path}`;
  }

  return token;
}

/**
 * Redact credentials from a remote URL (or URLs embedded in free text such
 * as git fetch stderr): userinfo (passwords and usernames, usernames can
 * be tokens), credential-ish query params, and fragments are removed;
 * scp-style `user@host:path` becomes `host:path`. Scheme/host/port/path
 * shape is otherwise preserved; non-URL input passes through unchanged.
 * Never throws.
 * @param input - a remote URL, or text containing remote URLs
 * @returns the redacted string
 */
export function redactRemoteUrl(input: string,): string {
  try {
    if (!/\s/.test(input,)) { return redactToken(input,); }
    return input.replace(EMBEDDED_URL_RE, (match,) => redactToken(match,),);
  } catch {
    return "[redacted-remote]";
  }
}
