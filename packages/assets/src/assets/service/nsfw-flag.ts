// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW asset flag — the v1 rating signal.
 *
 * Assets carry no intrinsic rating column: an asset counts as NSFW when it
 * is linked to an actor whose `content_rating` is NSFW
 * (`asset_links.entity_type = 'actor'` → `actors.content_rating`).
 *
 * Intrinsic fallback: an uploader-declared rating tag (`asset_tags.tag` in
 * `NSFW_ASSET_TAGS`) also flags the asset when no NSFW actor link exists; a
 * moderation service can supersede this later.
 *
 * Consumers:
 * - `src/routes/assets.ts` batch download (gated callers get flagged assets
 *   omitted),
 * - message attachment serialization (`routes/messages/helpers.ts`) and the
 *   gallery view-model (`routes/views/view-models/gallery-grid.ts`), which
 *   surface the flag to clients so a user-level blur preference can cover
 *   permitted NSFW media behind a click-to-reveal affordance.
 */
import type { Kysely, } from "kysely";
import { AssetLinkEntity, } from "../../../../../src/db/enums";
import type { ContentRating, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { isNsfwRating, } from "../../../../../src/middleware/nsfw-gate/constants";

/** Asset tags that declare an intrinsic NSFW rating (uploader declaration). */
export const NSFW_ASSET_TAGS: readonly string[] = [
  "nsfw",
  "nsfw_mild",
  "nsfw_moderate",
  "nsfw_intense",
  "nsfw_extreme",
];

/**
 * Resolve the ids of assets linked to an NSFW-rated actor, in ONE query.
 * @param database Kysely handle
 * @param ids Candidate asset ids (deduplicated internally)
 * @returns {Promise<Set<string>>} The subset of `ids` flagged NSFW (possibly empty)
 */
export async function nsfwFlaggedAssetIds(
  database: Kysely<DB>,
  ids: readonly string[],
): Promise<Set<string>> {
  const flagged = new Set<string>();
  if (ids.length === 0) { return flagged; }

  const rows = await database
    .selectFrom("asset_links as al",)
    .innerJoin("actors as act", "act.id", "al.entity_id",)
    .select(["al.asset_id", "act.content_rating",],)
    .where("al.entity_type", "=", AssetLinkEntity.Actor,)
    .where("al.asset_id", "in", [...ids,],)
    .execute();

  for (const row of rows) {
    if (isNsfwRating(row.content_rating as ContentRating,)) {
      flagged.add(row.asset_id,);
    }
  }

  // Intrinsic fallback: an uploader-declared rating tag flags the asset even
  // when no NSFW actor link exists (explicit media attached without a
  // character). Any tag scope counts - over-flagging only hides more.
  const declared = await database
    .selectFrom("asset_tags",)
    .select("asset_id",)
    .where("asset_id", "in", [...ids,],)
    .where("tag", "in", [...NSFW_ASSET_TAGS,],)
    .execute();

  for (const row of declared) { flagged.add(row.asset_id,); }

  return flagged;
}
