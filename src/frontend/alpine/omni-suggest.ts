// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search static-vocabulary suggestions (slice U7).
 *
 * Completes DSL field names and their static enum values while typing in the
 * search input. Zero network traffic: the vocabulary is derived directly from
 * the server field registry (`src/search/dsl.ts`), so it cannot drift. The
 * server still owns DSL parsing — this module only proposes tokens and builds
 * insert-ready text matching the grammar's quoting rule.
 */

import { DSL_FIELDS, } from "../../search/dsl";
import type { DslFieldSpec, } from "../../search/dsl";
import type { OmniSuggestItem, } from "./types";

/** Caret-token range replaced when a suggestion is accepted. */
export interface SuggestContext {
  start: number;
  end: number;
}

/** Candidate list plus the text range it replaces. */
export interface SuggestResult extends SuggestContext {
  candidates: OmniSuggestItem[];
}

interface FieldVocab {
  name: string;
  values: readonly string[];
}

/**
 * Collect static enum values for a field: field-level `values` first, then
 * per-surface values in registry order, de-duplicated.
 * @param spec - the field registry entry.
 * @returns static values (possibly empty).
 */
function collectFieldValues(spec: DslFieldSpec,): readonly string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  const add = (list: readonly string[] | undefined,) => {
    for (const value of list ?? []) {
      if (seen.has(value,)) { continue; }
      seen.add(value,);
      values.push(value,);
    }
  };

  add(spec.values,);
  for (const support of Object.values(spec.surfaces,)) { add(support?.values,); }
  return values;
}

const FIELD_VOCAB: readonly FieldVocab[] = Object.entries(DSL_FIELDS,).map(([name, spec,],) => ({
  name,
  values: collectFieldValues(spec,),
}));

const FIELD_VOCAB_BY_NAME: ReadonlyMap<string, FieldVocab> = new Map(
  FIELD_VOCAB.map((entry,) => [entry.name, entry,] as const),
);

const BARE_VALUE_RE = /^[^\s"]+$/;

/**
 * Build an insert-ready DSL value token. Bare unless the value needs quoting
 * (empty, whitespace, or a double quote); inside quotes only `\` and `"` are
 * escaped, matching the grammar plan.
 * @param value - raw value text.
 * @returns bare value or `"..."` quoted form.
 */
export function insertTextForValue(value: string,): string {
  if (value !== "" && BARE_VALUE_RE.test(value,)) { return value; }
  const escaped = value.replaceAll("\\", "\\\\",).replaceAll('"', '\\"',);
  return `"${escaped}"`;
}

/**
 * Propose tokens for the caret token in the search input.
 *
 * A bare token completes field names; `field:prefix` completes that field's
 * static enum values. A leading `-` (DSL negation) is kept outside the
 * replaced range. Returns null when the query is empty, the caret is not in
 * a token, the token is quoted, or nothing matches.
 * @param value - full input value.
 * @param caret - caret offset in `value`.
 * @returns replacement range + candidates, or null.
 */
export function computeSuggestions(value: string, caret: number,): SuggestResult | null {
  if (caret < 0 || caret > value.length) { return null; }
  if (value.trim() === "") { return null; }

  let start = caret;
  while (start > 0 && !/\s/.test(value.charAt(start - 1,),)) { start -= 1; }
  let end = caret;
  while (end < value.length && !/\s/.test(value.charAt(end,),)) { end += 1; }

  let token = value.slice(start, end,);
  if (token.startsWith("-",)) {
    token = token.slice(1,);
    start += 1;
  }

  if (token === "" || token.includes('"',)) { return null; }

  const colon = token.indexOf(":",);
  if (colon === -1) { return suggestFields(start, end, token,); }
  return suggestValues(start, end, token.slice(0, colon,), token.slice(colon + 1,),);
}

/**
 * Match partial bare tokens against canonical field names.
 * @param start - replacement range start.
 * @param end - replacement range end.
 * @param prefix - typed partial field name.
 * @returns candidates or null.
 */
function suggestFields(start: number, end: number, prefix: string,): SuggestResult | null {
  const needle = prefix.toLowerCase();
  const candidates: OmniSuggestItem[] = [];
  for (const entry of FIELD_VOCAB) {
    if (!entry.name.startsWith(needle,)) { continue; }
    const insertText = `${entry.name}:`;
    candidates.push({ kind: "field", field: entry.name, label: insertText, insertText, },);
  }

  return candidates.length > 0 ? { start, end, candidates, } : null;
}

/**
 * Match the value prefix after `field:` against that field's static values.
 * @param start - replacement range start.
 * @param end - replacement range end.
 * @param field - canonical field name before the colon.
 * @param prefix - typed value prefix.
 * @returns candidates or null.
 */
function suggestValues(
  start: number,
  end: number,
  field: string,
  prefix: string,
): SuggestResult | null {
  const entry = FIELD_VOCAB_BY_NAME.get(field,);
  if (!entry) { return null; }
  const needle = prefix.toLowerCase();
  const candidates: OmniSuggestItem[] = [];
  for (const val of entry.values) {
    if (!val.toLowerCase().startsWith(needle,)) { continue; }
    const insertText = `${field}:${insertTextForValue(val,)}`;
    candidates.push({ kind: "value", field, value: val, label: insertText, insertText, },);
  }

  return candidates.length > 0 ? { start, end, candidates, } : null;
}

/**
 * Replace the suggestion token range with the accepted insert text.
 * @param value - full input value.
 * @param range - token range from {@link computeSuggestions}.
 * @param insertText - insert-ready token.
 * @returns new input value and caret offset.
 */
export function applySuggestion(
  value: string,
  range: SuggestContext,
  insertText: string,
): { value: string; caret: number } {
  const next = value.slice(0, range.start,) + insertText + value.slice(range.end,);
  return { value: next, caret: range.start + insertText.length, };
}
