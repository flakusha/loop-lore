// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search DSL public surface (slice U1).
 *
 * `parseDsl` never throws and never asks for a 400 (OD-8): malformed input
 * falls back to the plain path with a `malformed` notice, and a query without a
 * single allowlisted field clause reports `mode: "plain"` so the caller keeps
 * today's code path verbatim — `12:30`, `16:9`, `https://x/y` and `foo:bar`
 * (unknown field) all stay plain text.
 *
 * No DB, no I/O, no side effects. `DSL_FIELDS` is the single field source of
 * truth the suggest endpoint (slice B) and the pushdown slices derive from.
 */
export { parseDsl, } from "./parser";
export {
  DSL_ALIASES,
  DSL_FIELDS,
  DSL_MAX_CLAUSES,
  DSL_MAX_FIELD_CLAUSES,
  DSL_MAX_VALUE_LENGTH,
  DSL_SURFACES,
} from "./registry";
export type {
  DslAlias,
  DslFieldSpec,
  DslFieldStatus,
  DslOperator,
  DslSurface,
  DslSurfaceSupport,
  DslValueKind,
} from "./registry";
export type { DslClause, DslNotice, DslNoticeCode, DslParseResult, DslValue, } from "./types";
