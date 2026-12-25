// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared invariant owner for swipe-variant removal. Variant rows are plain
 * messages with a `parent_id`; they go through the generic message delete
 * paths (DELETE /api/v1/messages/:id hard/soft and the bulk-delete route),
 * so every removal of a variant row must keep the parent's persisted
 * `selected_swipe_index` addressing the same visible variant afterwards.
 *
 * The persisted index is an ORDINAL into the parent's visible sibling set,
 * ordered `swipe_index asc, created_at asc` — the same set and order the
 * GET/PATCH variant selector addresses (read-handlers.ts) and the same set
 * read.ts clamps against on readback.
 *
 * Rule after removing the variant at visible position `p` with persisted
 * selection `s` over the shrunken set of `c` visible variants:
 * - `s > p`  → `s - 1` (selection stays on the same variant),
 * - `s == p` → `min(s, c - 1)` (prefer the same position, else the previous
 *   variant), and `0` when no visible variants remain — consistent with
 *   read.ts, which resolves an empty set to index 0,
 * - `s < p`  → unchanged.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/** Parent coordinates plus the visible-set ordinal of a variant to remove. */
export interface RemovedVariant {
  parentId: string;
  chatId: string;
  position: number;
}

/**
 * Ordinal of `variantId` among its parent's visible siblings, or null when
 * the row has no parent, is not in the visible set, or the parent has none.
 * Capture BEFORE the row is deleted or hidden — afterwards it is gone from
 * the visible set by construction.
 *
 * @param database
 * @param variantId
 */
export async function captureVariantPosition(
  database: Kysely<DB>,
  variantId: string,
): Promise<RemovedVariant | null> {
  const row = await database
    .selectFrom("messages",)
    .select(["parent_id", "chat_id",],)
    .where("id", "=", variantId,)
    .executeTakeFirst();

  if (!row?.parent_id || !row.chat_id) { return null; }

  const visible = await database
    .selectFrom("messages",)
    .select("id",)
    .where("parent_id", "=", row.parent_id,)
    .where("chat_id", "=", row.chat_id,)
    .where("visibility", "=", "visible",)
    .orderBy("swipe_index", "asc",)
    .orderBy("created_at", "asc",)
    .execute();

  const position = visible.findIndex((v,) => v.id === variantId);
  return position >= 0 ? { parentId: row.parent_id, chatId: row.chat_id, position, } : null;
}

/**
 * Re-derive the parent's `selected_swipe_index` after the variant that sat
 * at visible position `removedPosition` was deleted or hidden. Writes only
 * when the persisted value would otherwise point at the wrong variant.
 *
 * @param database
 * @param removed
 */
export async function shiftSelectionAfterRemoval(
  database: Kysely<DB>,
  removed: RemovedVariant,
): Promise<void> {
  const { parentId, chatId, position: removedPosition, } = removed;
  const visible = await database
    .selectFrom("messages",)
    .select("id",)
    .where("parent_id", "=", parentId,)
    .where("chat_id", "=", chatId,)
    .where("visibility", "=", "visible",)
    .orderBy("swipe_index", "asc",)
    .orderBy("created_at", "asc",)
    .execute();

  const parent = await database
    .selectFrom("messages",)
    .select("selected_swipe_index",)
    .where("id", "=", parentId,)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (!parent) { return; }

  const raw = parent.selected_swipe_index;
  const selected = raw === null || !Number.isFinite(raw,) ? 0 : Math.max(0, Math.floor(raw,),);
  const count = visible.length;
  const next = selected > removedPosition
    ? selected - 1
    : selected === removedPosition
    ? (count > 0 ? Math.min(selected, count - 1,) : 0)
    : selected;

  if (next === selected) { return; }

  await database
    .updateTable("messages",)
    .set({ selected_swipe_index: next, },)
    .where("id", "=", parentId,)
    .where("chat_id", "=", chatId,)
    .execute();
}
