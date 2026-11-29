// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Owner scoping shared by every restart sweep's `owner_slug` predicate.
 *
 * Two modes exist and they are the only two ways a sweep selects rows:
 *
 * - **boot** (`instanceSlug`) — the booting instance fails its own rows plus
 *   ownerless rows (written before owner scoping, or by a process without a
 *   stable identity). `instanceSlug: null` fails ownerless rows only.
 * - **exact** (`ownerSlug`) — an operator sweep against one retired or
 *   renamed instance. Only rows carrying exactly that slug are selected;
 *   ownerless rows may belong to a live slug-less instance and are never touched.
 *
 * Every sweep builds its predicate through {@link ownerSlugExpression} so the
 * two modes can never drift apart between stores.
 */
import type { Expression, ExpressionBuilder, SqlBool, } from "kysely";

/** Boot-mode scope: the booting instance's identity. */
export interface BootOwnerScope {
  /** `resolveInstanceSlugOrNull()`; null/undefined sweeps ownerless rows only. */
  readonly instanceSlug?: string | null;
}

/** Exact-mode scope: one specific owner slug, nothing else. */
export interface ExactOwnerScope {
  readonly ownerSlug: string;
}

/** The owner scope of one sweep pass. */
export type OwnerSlugScope = BootOwnerScope | ExactOwnerScope;

/** Whether a pass writes terminal states (`apply`) or only counts (`preview`). */
export type SweepMode = "apply" | "preview";

/**
 * Narrow an owner scope to the exact mode.
 * @param scope - the scope to test
 * @returns true when the scope names one exact owner slug
 */
export function isExactOwnerScope(scope: OwnerSlugScope,): scope is ExactOwnerScope {
  return "ownerSlug" in scope;
}

/**
 * Build the `owner_slug` predicate for one sweep mode.
 * @param eb - expression builder of the querying statement
 * @param column - the owner column, e.g. `eb.ref("owner_slug")`
 * @param scope - boot or exact scope
 * @returns the predicate expression to pass to `where`
 */
export function ownerSlugExpression<TDB, TB extends keyof TDB,>(
  eb: ExpressionBuilder<TDB, TB>,
  column: Expression<unknown>,
  scope: OwnerSlugScope,
): Expression<SqlBool> {
  if (isExactOwnerScope(scope,)) {
    return eb(column, "=", scope.ownerSlug,);
  }

  const slug = scope.instanceSlug ?? null;
  if (slug != null) {
    return eb.or([eb(column, "=", slug,), eb(column, "is", null,),],);
  }

  return eb(column, "is", null,);
}
