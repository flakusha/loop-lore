// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Minimal JS/TS lexer for the i18n static-key gate: forward-walks source
 * text tracking string literals, template literals (with ${...}
 * interpolations, where quoting reverts to code rules), and call paren
 * depth. Comments are assumed pre-masked (see maskComments in
 * i18n-keys.mjs).
 */

function isWordChar(code,) {
  return (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57);
}

/** Word-boundary-guarded t( detection (mirrors the old /\bt\(/ regex). */
export function isCallStart(text, i,) {
  return text.startsWith("t(", i,) && (i === 0 || !isWordChar(text.charCodeAt(i - 1,),));
}

/**
 * Shared lexing step: advance one character from code/string/template
 * state. Mutates and reads the state object { inStr, strCh, tpl } where
 * tpl is a stack of interpolation brace depths (0 = inside template text).
 * @returns the next index to read.
 */
export function step(text, i, state,) {
  const ch = text[i];
  if (state.inStr) {
    if (ch === "\\") { return i + 2; }
    // A single- or double-quoted JS string cannot span lines. Closing on a
    // newline keeps a regex literal like /filename="?x"?/ from poisoning
    // string state for the rest of the file (bounded recovery, same
    // robustness as the old per-line scanner).
    if (ch === state.strCh || ch === "\n") { state.inStr = false; }
    return i + 1;
  }
  const t = state.tpl.length;
  if (t > 0 && state.tpl[t - 1] === 0) {
    // Inside template text: quotes are literal characters.
    if (ch === "\\") { return i + 2; }
    if (ch === "`") {
      state.tpl.pop();
      return i + 1;
    }
    if (ch === "$" && text[i + 1] === "{") {
      state.tpl[t - 1] = 1;
      return i + 2;
    }
    return i + 1;
  }
  // Code (top level or inside a template interpolation).
  if (ch === '"' || ch === "'") {
    state.inStr = true;
    state.strCh = ch;
    return i + 1;
  }
  if (ch === "`") {
    state.tpl.push(0,);
    return i + 1;
  }
  if (t > 0) {
    if (ch === "{") {
      state.tpl[t - 1]++;
      return i + 1;
    }
    if (ch === "}") {
      state.tpl[t - 1] = state.tpl[t - 1] === 1 ? 0 : state.tpl[t - 1] - 1;
      return i + 1;
    }
  }
  return i + 1;
}

/**
 * Scan a t() call's argument span from its open paren at `open`, stopping
 * at the matching close paren or at `limit` (a bounded window so a
 * mis-lexed call cannot swallow the rest of the file).
 * @returns { end, closed } — end is exclusive.
 */
export function findCallEnd(text, open, limit, ignoreStrings = false,) {
  const state = { inStr: false, strCh: "", tpl: [], };
  let depth = 1;
  let i = open + 1;
  while (i < limit) {
    const ch = text[i];
    if (
      (ignoreStrings || (state.inStr === false && state.tpl.length === 0))
    ) {
      if (ch === "(") {
        depth++;
        i++;
        continue;
      }
      if (ch === ")") {
        depth--;
        if (depth === 0) { return { end: i + 1, closed: true, }; }
        i++;
        continue;
      }
    }
    i = ignoreStrings ? i + 1 : step(text, i, state,);
  }
  return { end: limit, closed: false, };
}

/**
 * Walk pre-masked source text and return every t( call site that is not
 * inside a quoted string: a t( in code or in template-literal text can be
 * a live call (server-side templates embed t() in backtick HTML), but a
 * t( inside a quoted string is string text, not a call. Each site:
 * { start, open, end, closed }.
 * @param windowFor - maps a call's open-paren index to the exclusive scan
 *   limit for that call (bounded window; unclosed within it = not closed).
 * @param ignoreStrings - treat every character as code (HTML mode: t()
 *   lives inside quoted attributes, so string state must not apply).
 */
export function findCallSites(text, windowFor, ignoreStrings = false,) {
  const sites = [];
  const state = { inStr: false, strCh: "", tpl: [], };
  let i = 0;
  while (i < text.length) {
    if (
      (ignoreStrings || state.inStr === false) &&
      isCallStart(text, i,)
    ) {
      const open = i + 1;
      const { end, closed, } = findCallEnd(text, open, windowFor(open,), ignoreStrings,);
      sites.push({ start: i, open, end, closed, },);
      i = open;
      continue;
    }
    i = ignoreStrings ? i + 1 : step(text, i, state,);
  }
  return sites;
}

/**
 * Index of the first top-level comma in a t() argument span, so a params
 * object cannot be mistaken for keys or literals.
 * @param span
 * @returns {number}
 */
export function firstArgEnd(span,) {
  let depth = 0;
  let inStr = false;
  let strCh = "";
  for (let i = 0; i < span.length; i++) {
    const ch = span[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === strCh) { inStr = false; }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      strCh = ch;
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
    } else if (ch === "," && depth === 0) {
      return i;
    }
  }
  return span.length;
}
