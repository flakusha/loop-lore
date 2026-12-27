#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Template-literal first-argument parsing and family matching for the
 * blocking i18n gate (scripts/check/i18n-keys.mjs). Split out of the gate
 * so each check script stays under its size budget; the family table and
 * key enumeration live in i18n-dynamic-families.mjs.
 */

/**
 * Parse a candidate first argument that is a single whole template literal.
 * Static text between interpolations is collected in order; interpolation
 * expressions are counted.
 * @param arg {string} trimmed first-argument text
 * @returns {{ statics: string[], count: number } | null} null when the
 *   argument is not one whole backtick template literal
 */
export function parseTemplateArg(arg,) {
  if (arg.length < 2 || !arg.startsWith("`",) || !arg.endsWith("`",)) { return null; }
  const body = arg.slice(1, -1,);
  const statics = [];
  let current = "";
  let count = 0;
  let interpDepth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (interpDepth === 0 && ch === "$" && body[i + 1] === "{") {
      statics.push(current,);
      current = "";
      interpDepth = 1;
      count++;
      i++;
      continue;
    }
    if (interpDepth > 0) {
      if (ch === "{") { interpDepth++; }
      else if (ch === "}") { interpDepth--; }
      continue;
    }
    if (ch === "\\" && i + 1 < body.length) {
      current += body[i] + body[i + 1];
      i++;
      continue;
    }
    current += ch;
  }
  statics.push(current,);
  return { statics, count, };
}

/**
 * Match a parsed template-literal argument against the family table.
 * A family matches when the interpolation sits exactly where the family's
 * static text sits: prefix + one interpolation (+ optional suffix), or a
 * prefix followed only by interpolations (adjacent expressions building one
 * value, e.g. `worlds.wizardStep${Cap(id)}${rest(id)}`).
 * @param parsed {{ statics: string[], count: number }}
 * @param families {object[]} the DYNAMIC_FAMILIES table
 * @returns {object | null} the matching family entry, or null
 */
export function matchFamily(parsed, families,) {
  for (const family of families) {
    if (parsed.count < 1) { continue; }
    if (parsed.statics[0] !== family.prefix) { continue; }
    if (family.suffix === undefined) {
      if (parsed.statics.slice(1,).every((s,) => s === "")) { return family; }
    } else if (
      parsed.count === 1 && parsed.statics[1] === family.suffix &&
      parsed.statics.length === 2
    ) {
      return family;
    }
  }
  return null;
}
