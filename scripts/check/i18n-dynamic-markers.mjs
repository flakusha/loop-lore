#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * i18n-dynamic-key marker policy for the blocking i18n gate
 * (scripts/check/i18n-keys.mjs). The marker exempts a dynamic t() call site
 * from static-key checking; this module owns where the marker may sit (the
 * same ranges the gate scans) and whether it carries a reason. Bare markers
 * are tolerated for one cycle (REASONLESS_MARKER_MODE "warn" in the gate),
 * then flip to blocking errors.
 */

/**
 * Whether an i18n-dynamic-key marker appears between the call line and the
 * nearest tag-closing line: inside the enclosing start tag's attribute
 * region, or in the comment block immediately preceding the element (a
 * `-->` terminator does not count as a tag close). Stops at element
 * boundaries, so a marker before element N never exempts a call in N+1.
 * @param rawLines unmasked source lines
 * @param callLine index of the line holding the t() call
 * @returns true when a marker is in scope
 */
export function markerAbove(rawLines, callLine,) {
  for (let k = callLine - 1; k >= 0; k--) {
    const line = rawLines[k];
    if (line.includes("i18n-dynamic-key",)) { return true; }
    if (line.includes(">",) && !line.trimEnd().endsWith("-->",)) { return false; }
  }
  return false;
}

/**
 * Whether the i18n-dynamic-key marker that allows a dynamic key carries a
 * reason. Reason syntax: text after the marker separated by ":" or wrapped
 * in parentheses, e.g. `// i18n-dynamic-key: fallback literals live above`.
 * @param rawLines unmasked source lines
 * @param callLine index of the line holding the t() call
 * @param isHtml whether the file is HTML (the marker may sit inside the
 *   enclosing start tag or the preceding comment — the same range
 *   markerAbove scans)
 * @returns {boolean}
 */
export function markerHasReason(rawLines, callLine, isHtml,) {
  const candidates = [rawLines[callLine], rawLines[callLine - 1],];
  if (isHtml) {
    for (let k = callLine - 1; k >= 0; k--) {
      if (rawLines[k].includes("i18n-dynamic-key",)) {
        candidates.push(rawLines[k],);
        break;
      }
      if (rawLines[k].includes(">",) && !rawLines[k].trimEnd().endsWith("-->",)) { break; }
    }
  }
  for (const line of candidates) {
    if (line && line.includes("i18n-dynamic-key",)) {
      return /i18n-dynamic-key\s*[:(]\s*\S/.test(line,);
    }
  }
  return true;
}

/**
 * Render the gate's blocking findings as console lines (everything except
 * the dynamic-family and bare-marker reports, which the sibling modules
 * own). Callers print the lines and exit 1 when any finding exists.
 * @param findings {{ missing: {key,file,line}[], literals: {literal,file,line}[], unquoted: {unquoted,file,line}[], dynamics: {dynamic,file,line}[] }}
 * @returns {string[]}
 */
export function gateFindingLines(findings,) {
  const lines = [];
  if (findings.missing.length > 0) {
    lines.push(`i18n - keys: ${findings.missing.length} key(s) missing from en.json:`,);
    for (const { key, file, line, } of [...findings.missing,].sort((a, b,) => a.key.localeCompare(b.key,))) {
      lines.push(`  ${key}  (${file}:${line})`,);
    }
  }
  if (findings.literals.length > 0) {
    lines.push(`i18n - keys: ${findings.literals.length} literal(s) passed to t() instead of a catalog key:`,);
    for (
      const { literal, file, line, } of [...findings.literals,].sort((a, b,) => a.literal.localeCompare(b.literal,))
    ) {
      lines.push(`  "${literal}"  (${file}:${line})`,);
    }
  }
  if (findings.unquoted.length > 0) {
    lines.push(
      `i18n - keys: ${findings.unquoted.length} unquoted identifier(s) passed to t() instead of a quoted catalog key:`,
    );
    for (
      const { unquoted: ident, file, line, } of [...findings.unquoted,].sort((a, b,) =>
        a.unquoted.localeCompare(b.unquoted,)
      )
    ) {
      lines.push(`  ${ident}  (${file}:${line})`,);
    }
  }
  if (findings.dynamics.length > 0) {
    lines.push(`i18n - keys: ${findings.dynamics.length} unresolvable dynamic t() key expression(s):`,);
    for (
      const { dynamic, file, line, } of [...findings.dynamics,].sort((a, b,) => a.dynamic.localeCompare(b.dynamic,))
    ) {
      lines.push(`  ${dynamic}  (${file}:${line})`,);
    }
  }
  return lines;
}

/**
 * Render the unkeyed runtime-command report.
 * @param unkeyed {string[]} command names without a commands.<name> key
 * @returns {string[]}
 */
export function unkeyedCommandLines(unkeyed,) {
  if (unkeyed.length === 0) { return []; }
  return [
    `i18n - keys: ${unkeyed.length} runtime command(s) without a commands.<name> key in en.json:`,
    ...[...unkeyed,].sort().map((name,) => `  commands.${name}`),
  ];
}

/**
 * Render the bare-marker report: warn lines (one-cycle grace) or blocking
 * failure lines, per the gate's REASONLESS_MARKER_MODE.
 * @param reasonless {{ file: string, line: number }[]} bare-marker sites
 * @param mode {"warn" | "error"} the gate's REASONLESS_MARKER_MODE
 * @returns {{ lines: string[], blocking: boolean }}
 */
export function reasonlessReport(reasonless, mode,) {
  if (reasonless.length === 0) { return { lines: [], blocking: false, }; }
  const blocking = mode === "error";
  const lines = [
    blocking
      ? `i18n - keys: ${reasonless.length} i18n-dynamic-key marker(s) without a reason:`
      : `i18n - keys: WARNING ${reasonless.length} i18n-dynamic-key marker(s) without a reason (will become an error; write "i18n-dynamic-key: <reason>"):`,
  ];
  for (const { file, line, } of [...reasonless,].sort((a, b,) => a.file.localeCompare(b.file,))) {
    lines.push(`  (${file}:${line})`,);
  }
  return { lines, blocking, };
}
