// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The DSL entry point: tokenize, recognize allowlisted fields, apply caps, and
 * report notices without ever throwing.
 */
import { buildClause, dedupeScopeClauses, } from "./clause";
import {
  DSL_ALIASES,
  DSL_FIELDS,
  DSL_MAX_CLAUSES,
  DSL_MAX_FIELD_CLAUSES,
  DSL_MAX_VALUE_LENGTH,
  DSL_SURFACES,
  type DslSurface,
} from "./registry";
import { tokenize, } from "./tokenizer";
import type { DslClause, DslNotice, DslParseResult, } from "./types";

const FIELD_PREFIX = /^([a-z][a-z0-9-]*):([\s\S]*)$/;

/**
 * Parse an omni-search query into free-text terms, field clauses and notices.
 *
 * Pure and total: never throws, never signals a 400. `mode` is `"plain"` unless
 * at least one allowlisted field clause survived, in which case the caller may
 * strip the clauses and fan out per {@link DslParseResult.surfaces}.
 * @param q - raw query text (the route's maxLength cap is enforced upstream)
 * @returns terms, clauses, surfaces and notices
 */
export function parseDsl(q: string,): DslParseResult {
  const notices: DslNotice[] = [];
  const clauses: DslClause[] = [];
  const terms: string[] = [];
  const excludedTerms: string[] = [];
  const unknownFields: string[] = [];
  const entries: Array<{ text: string; negated: boolean; unknown: boolean }> = [];
  let surfaces: DslSurface[] = [...DSL_SURFACES,];

  const tokens = tokenize(q,);
  if (tokens === null) {
    return { mode: "plain", terms, excludedTerms, clauses, surfaces, notices: [{ code: "malformed", },], };
  }

  let clauseCount = 0;
  let fieldCount = 0;
  let capHit = false;
  for (const token of tokens) {
    if (clauseCount >= DSL_MAX_CLAUSES) {
      capHit = true;
      break;
    }

    clauseCount += 1;
    const head = token.segments[0];
    const match = head && !head.quoted ? FIELD_PREFIX.exec(head.text,) : null;
    const valueText = match
      ? (match[2] ?? "") + token.segments.slice(1,).map((s,) => s.text).join("",)
      : "";

    const text = token.segments.map((s,) => s.text).join("",);
    // A field-shaped clause needs a value; `type:` alone stays plain text.
    if (match && valueText.length > 0) {
      const name = match[1] ?? "";
      const alias = DSL_ALIASES[name];
      const canonical = alias?.field ?? name;
      const spec = DSL_FIELDS[canonical];
      if (!spec) {
        // Unknown field: plain text unless another clause puts us in DSL mode.
        unknownFields.push(name,);
        entries.push({ text, negated: token.negated, unknown: true, },);
        continue;
      }

      if (fieldCount >= DSL_MAX_FIELD_CLAUSES) {
        capHit = true;
        continue;
      }

      fieldCount += 1;
      if (valueText.length > DSL_MAX_VALUE_LENGTH) {
        notices.push({ code: "clause-cap", field: canonical, },);
        continue;
      }

      const outcome = buildClause(spec, canonical, token.negated, valueText, alias?.operator,);
      if ("code" in outcome) { notices.push(outcome,); }
      else { clauses.push(outcome,); }

      continue;
    }

    if (text.length === 0) { continue; }
    entries.push({ text, negated: token.negated, unknown: false, },);
  }

  if (capHit) { notices.push({ code: "clause-cap", },); }

  dedupeScopeClauses(clauses, notices,);

  for (const clause of clauses) {
    if (clause.field !== "in") { continue; }
    const wanted = clause.values[0]?.raw;
    surfaces = clause.negated ? surfaces.filter((s,) => s !== wanted) : surfaces.filter((s,) => s === wanted);
  }

  for (const clause of clauses) {
    const support = DSL_FIELDS[clause.field]?.surfaces;
    for (const surface of surfaces) {
      const entry = support?.[surface];
      if (!entry || entry.status === "missing") {
        notices.push({ code: "unsupported-field", field: clause.field, surface, },);
      }
    }
  }

  const mode = clauses.length > 0 ? "dsl" : "plain";
  if (mode === "dsl") {
    for (const field of unknownFields) { notices.push({ code: "unknown-field", field, },); }
  }

  for (const entry of entries) {
    // Unknown fields stay plain text in plain mode; DSL mode ignores them.
    if (entry.unknown && mode === "dsl") { continue; }
    if (entry.negated) { excludedTerms.push(entry.text,); }
    else { terms.push(entry.text,); }
  }

  return { mode, terms, excludedTerms, clauses, surfaces, notices, };
}
