// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Parsed-value shapes and the public result of {@link parseDsl}.
 */
import type { DslOperator, DslSurface, } from "./registry";

/** Additive notice codes; a notice is never an error path. */
export type DslNoticeCode =
  | "unknown-field"
  | "unsupported-field"
  | "bad-range"
  | "malformed"
  | "clause-cap"
  | "unresolved-value"
  | "conflicting-scope";

/** One parsed operand: text as typed plus the normalized form for numeric/date fields. */
export interface DslValue {
  raw: string;
  /** Set when the field kind is `number` (unit suffixes and `a/b` ratios applied). */
  number?: number;
  /** Set when the field kind is `date` — canonical `YYYY-MM-DD`. */
  date?: string;
}

/** One allowlisted field clause. */
export interface DslClause {
  /** Canonical registry name. */
  field: string;
  /** True when the clause carried a leading `-`. */
  negated: boolean;
  operator: DslOperator;
  /** One operand for `eq`/compares, two (`lo`, `hi`) for `range`. */
  values: DslValue[];
}

/** Additive, non-fatal parse notice. */
export interface DslNotice {
  code: DslNoticeCode;
  field?: string;
  surface?: DslSurface;
}

/** Result of {@link parseDsl}. */
export interface DslParseResult {
  /** `"plain"` ⇒ caller takes today's code path verbatim with the raw `q`. */
  mode: "plain" | "dsl";
  /** Positive free-text terms for the untouched FTS path (quotes collapsed). */
  terms: string[];
  /** Negated free-text terms, kept out of `terms` so FTS never ANDs them. */
  excludedTerms: string[];
  clauses: DslClause[];
  /** Surfaces to fan out to — all four unless `in:` narrows them. */
  surfaces: DslSurface[];
  notices: DslNotice[];
}
