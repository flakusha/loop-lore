// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Strict redaction for imported external transcripts (untrusted data). */

const SECRET_PREFIX_PATTERNS: Array<{ re: RegExp; prefixGroup: number }> = [
  { re: /\b(Bearer\s+)[A-Za-z0-9._\-+/=]{12,}/gi, prefixGroup: 1, },
];

const SECRET_WHOLE_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const SECRET_KV =
  /\b(api[_-]?key|token|secret|password|passwd|authorization|cookie|session[_-]?id|access[_-]?key|private[_-]?key)\b(\s*[:=]\s*)(["']?)([^\s"',}\]]{6,})/gi;

const SECRET_JSON =
  /("(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|session[_-]?id|access[_-]?key|private[_-]?key)"\s*:\s*")([^"]*)(")/gi;

const HOME_PATH = /\/(?:home|Users)\/[^\s"'`,;)\]}]+/g;

export interface RedactionOptions {
  redactSecrets: boolean;
  redactAbsoluteHomePaths: boolean;
}

/** Redact secret-like values from one string. */
export function redactText(text: string, opts: RedactionOptions,): string {
  let out = text;
  if (opts.redactSecrets) {
    for (const { re, } of SECRET_PREFIX_PATTERNS) {
      out = out.replace(re, (_m, prefix: string,) => `${prefix}[REDACTED]`,);
    }

    for (const re of SECRET_WHOLE_PATTERNS) {
      out = out.replace(re, "[REDACTED]",);
    }

    out = out.replace(SECRET_KV, (_m, key: string, sep: string, quote: string,) => `${key}${sep}${quote}[REDACTED]`,);
    out = out.replace(SECRET_JSON, (_m, a: string, _v: string, c: string,) => `${a}[REDACTED]${c}`,);
  }

  if (opts.redactAbsoluteHomePaths) {
    out = out.replace(HOME_PATH, (m,) => {
      const parts = m.split("/",);
      if (parts.length >= 4) {
        return `/${parts[1]}/[REDACTED]/.../${parts[parts.length - 1]}`;
      }

      return "/[REDACTED_PATH]";
    },);
  }

  return out;
}

/** Deep-redact all strings in a JSON-like value (bounded depth). */
export function redactUnknown(value: unknown, opts: RedactionOptions, depth = 0,): unknown {
  if (depth > 24) { return "[REDACTED_DEPTH]"; }
  if (typeof value === "string") { return redactText(value, opts,); }
  if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value,)) { return value.slice(0, 200,).map((v,) => redactUnknown(v, opts, depth + 1,)); }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v,] of Object.entries(value as Record<string, unknown>,).slice(0, 200,)) {
      // Drop values for secret-named keys entirely.
      if (
        opts.redactSecrets &&
        /(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|private[_-]?key)/i.test(k,)
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactUnknown(v, opts, depth + 1,);
      }
    }

    return out;
  }

  return "[REDACTED]";
}
