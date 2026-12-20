// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Clause construction: one recognized field clause → clause or notice, plus
 * duplicate-scope reconciliation.
 */
import { parseOperand, } from "./operand";
import type { DslFieldSpec, DslOperator, } from "./registry";
import type { DslClause, DslNotice, } from "./types";

const COMPARE_PREFIX = /^(>=|<=|>|<)([\s\S]*)$/;
const DIMS = /^\d+x\d+$/;

const COMPARES: Readonly<Record<string, DslOperator>> = { ">=": "gte", ">": "gt", "<=": "lte", "<": "lt", };

/**
 * Turn one recognized field clause into a clause or the notice that replaced it.
 * @param spec - registry entry for the canonical field
 * @param field - canonical field name
 * @param negated - leading `-`
 * @param text - unescaped value text
 * @param aliasOperator - operator forced by the alias (`before:`/`after:`)
 * @returns the clause, or a notice (`bad-range` / `unresolved-value`)
 */
export function buildClause(
  spec: DslFieldSpec,
  field: string,
  negated: boolean,
  text: string,
  aliasOperator: DslOperator | undefined,
): DslClause | DslNotice {
  if (spec.kind === "number" || spec.kind === "date") {
    const rangeAt = text.indexOf("..",);
    if (rangeAt >= 0) {
      const lo = parseOperand(spec, text.slice(0, rangeAt,),);
      const hi = parseOperand(spec, text.slice(rangeAt + 2,),);
      const reversed = (lo?.number !== undefined && hi?.number !== undefined && lo.number > hi.number) ||
        (lo?.date !== undefined && hi?.date !== undefined && lo.date > hi.date);

      if (!lo || !hi || reversed) { return { code: "bad-range", field, }; }
      return { field, negated, operator: "range", values: [lo, hi,], };
    }

    const compare = COMPARE_PREFIX.exec(text,);
    const operator = compare ? COMPARES[compare[1] ?? ""] ?? "eq" : aliasOperator ?? "eq";
    const value = parseOperand(spec, compare ? compare[2] ?? "" : text,);
    if (!value) { return { code: "bad-range", field, }; }
    return { field, negated, operator, values: [value,], };
  }

  if (spec.kind === "dims") {
    const dims = text.toLowerCase();
    if (!DIMS.test(dims,)) { return { code: "unresolved-value", field, }; }
    return { field, negated, operator: "eq", values: [{ raw: dims, },], };
  }

  if (spec.values) {
    const canonical = spec.values.find((v,) => v.toLowerCase() === text.toLowerCase());
    if (canonical === undefined) { return { code: "unresolved-value", field, }; }
    return { field, negated, operator: "eq", values: [{ raw: canonical, },], };
  }

  return { field, negated, operator: aliasOperator ?? "eq", values: [{ raw: text, },], };
}

/**
 * X-5: duplicate `in:` axes conflict — the LAST one wins, earlier ones are
 * dropped in place, and the caller is told instead of getting a silent
 * intersection of every scope clause.
 * @param clauses - parsed clauses, mutated in place
 * @param notices - additive notice sink
 */
export function dedupeScopeClauses(clauses: DslClause[], notices: DslNotice[],): void {
  const scopeClauses = clauses.filter((clause,) => clause.field === "in");
  if (scopeClauses.length < 2) { return; }

  notices.push({ code: "conflicting-scope", field: "in", },);
  const winner = scopeClauses[scopeClauses.length - 1];
  for (let index = clauses.length - 1; index >= 0; index -= 1) {
    const clause = clauses[index];
    if (clause?.field === "in" && clause !== winner) { clauses.splice(index, 1,); }
  }
}
