// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lenient healing of near-valid JSON in tool-call arguments.
 *
 * Providers occasionally emit tool-call `arguments` strings that are *almost*
 * JSON: fenced ```json blocks, trailing commas, single quotes, smart quotes,
 * raw newlines inside string literals, or unbalanced brackets. Strict
 * `JSON.parse` remains the gate — healing only widens what reaches it, and the
 * result carries a `healed` discriminant so the caller can log the repair.
 *
 * @see .plan/tickets/TASK-harness-lenient-json-healing-in-ctx-call-args-validation.md
 */

import { safeJsonParse, } from "../../utils";

/** Outcome of an attempt to parse (and, if needed, heal) a tool-call arguments string. */
export type HealedToolArgs =
  | { ok: true; value: Record<string, unknown>; healed: boolean; raw: string; healedText: string }
  | { ok: false; error: Error; raw: string };

/** Smart quotes mapped to their ASCII counterpart. */
const SMART_QUOTES: Readonly<Record<string, string>> = {
  "\u201c": '"',
  "\u201d": '"',
  "\u2018": "'",
  "\u2019": "'",
};

/**
 * Strip a leading fenced code block (```json ... ```) leaving its body.
 * @param text - raw provider output
 * @returns the fence body, or the input unchanged when no fence is present
 */
function stripJsonFence(text: string,): string {
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\s*```$/.exec(text.trim(),);
  return fenced?.[1] ?? text;
}

/**
 * Whether the comma at index `i` is a trailing comma, i.e. the next
 * non-whitespace character closes a bracket.
 * @param text - candidate text
 * @param i - index of the comma
 * @returns true when the next meaningful character is `}` or `]`
 */
function isTrailingComma(text: string, i: number,): boolean {
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === undefined) { return false; }
    if (ch === "}" || ch === "]") { return true; }
    if (!/\s/.test(ch,)) { return false; }
  }

  return false;
}

/**
 * Rewrite obviously-wrong characters in one pass, tracking string-literal
 * state: smart quotes become ASCII quotes, single-quoted keys/values are
 * re-quoted, trailing commas drop, raw newlines inside literals are escaped,
 * and stray closers are removed while missing closers are appended.
 * @param text - fence-stripped candidate text
 * @returns repaired text (may still be invalid; caller must re-parse)
 */
function repairShape(text: string,): string | null {
  let out = "";
  let inString = false;
  let quote = '"';
  const closers: string[] = [];

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        const next = text[i + 1] ?? "";
        out += next === "\n" || next === "\r" ? "\\\n" : ch + next;
        i += next === "" ? 0 : 1;
        continue;
      }

      if (ch === quote) {
        inString = false;
        out += '"';
        continue;
      }

      if (ch === '"' && quote !== '"') {
        out += '\\"';
        continue;
      }

      if (ch === "\n" || ch === "\r") {
        out += ch === "\r" ? "\\r" : "\\n";
        continue;
      }

      out += ch;
      continue;
    }

    const smart = ch === undefined ? undefined : SMART_QUOTES[ch];
    if (smart !== undefined || ch === "'" || ch === '"') {
      inString = true;
      quote = ch === "\u201c" ? "\u201d" : ch === "\u2018" ? "\u2019" : ch ?? '"';
      out += '"';
      continue;
    }

    if (ch === "{") {
      closers.push("}",);
    } else if (ch === "[") {
      closers.push("]",);
    } else if (ch === "}" || ch === "]") {
      if (closers[closers.length - 1] === ch) {
        closers.pop();
      } else if (closers.length > 0) {
        // Mixed-up closer while brackets are still open — cannot be repaired
        // without changing meaning, so healing refuses the input.
        return null;
      } else {
        // Closer with an empty stack: stray trailing garbage — drop it.
        continue;
      }
    } else if (ch === "," && isTrailingComma(text, i,)) {
      continue;
    }

    out += ch;
  }

  while (closers.length > 0) {
    out += closers.pop();
  }

  return out;
}

/** Plain non-null, non-array object guard. */
function isPlainObject(value: unknown,): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value,);
}

/** Failure verdict for valid JSON that is not a plain object. */
function notObject(value: unknown,): { error: Error } {
  const kind = value === null ? "null" : Array.isArray(value,) ? "array" : typeof value;
  return { error: new Error(`not an object: ${kind}`,), };
}

/**
 * Parse tool-call arguments strictly. Already-valid JSON objects come back
 * untouched byte-for-byte (`healed: false`, `healedText === raw`); valid JSON
 * that is not an object fails closed with the existing contract preserved.
 * @param raw - raw arguments string from the provider
 * @returns parse verdict; on success `value` is a plain object
 */
export function healToolCallArguments(raw: string,): HealedToolArgs {
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok) {
    return healMalformedToolArgs(raw,);
  }

  const value = parsed.value;

  if (!isPlainObject(value,)) {
    return { ok: false, ...notObject(value,), raw, };
  }

  return { ok: true, value, healed: false, raw, healedText: raw, };
}

/**
 * Attempt to heal an arguments string that failed strict parsing.
 * Healing is best-effort: whatever still fails to parse fails closed with the
 * parse error, never silently reinterpreted.
 * @param raw - arguments string that `JSON.parse` rejected
 * @returns `{ ok: true, healed: true, healedText }` on a successful heal,
 * else `{ ok: false, error, raw }`.
 * @throws never — all outcomes are returned, not thrown
 */
export function healMalformedToolArgs(raw: string,): HealedToolArgs {
  const shape = repairShape(stripJsonFence(raw,).trim(),);
  if (shape === null) {
    return { ok: false, error: new Error("unrepairable bracket structure",), raw, };
  }

  const parsed = safeJsonParse<unknown>(shape,);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, raw, };
  }

  const value = parsed.value;
  const repaired = shape;

  if (!isPlainObject(value,)) {
    return { ok: false, ...notObject(value,), raw, };
  }

  return { ok: true, value, healed: true, raw, healedText: repaired, };
}
