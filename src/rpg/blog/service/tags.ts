// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { uid, } from "../../../utils.js";

// ── Tags (internal) ──────────────────────────────────────
/**
 * @param db
 * @param postId
 * @param tags
 * @returns {Promise<void>}
 */
export async function addTags(
  db: Kysely<DB>,
  postId: string,
  tags: string[],
): Promise<void> {
  const rows = Array.from(tags, (tag,) => ({
    id: uid(),
    post_id: postId,
    tag: tag.trim().toLowerCase(),
  }),);

  await db.insertInto("blog_tags",).values(rows,).execute();
}

/**
 * @param db
 * @param postId
 * @returns {Promise<void>}
 */
export async function clearTags(db: Kysely<DB>, postId: string,): Promise<void> {
  await db
    .deleteFrom("blog_tags",)
    .where("post_id", "=", postId,)
    .execute();
}

/**
 * @param db
 * @param postId
 * @returns {Promise<string[]>}
 */
export async function getTags(db: Kysely<DB>, postId: string,): Promise<string[]> {
  const rows = await db
    .selectFrom("blog_tags",)
    .select("tag",)
    .where("post_id", "=", postId,)
    .execute();

  return Array.from(rows, (r: any,) => r.tag as string,);
}
