// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { registerContentVersion, } from "../../../db/content-version";
import type { DB, } from "../../../db/schema";
import { notifyBlogPost, } from "../../../notifications/service";
import { jsonStringifyOr, uid, } from "../../../utils.js";
import { addTags, clearTags, getTags, } from "./tags";
import {
  BlogAuthorType,
  type BlogPostRow,
  BlogPostStatus,
  BlogPostVisibility,
  type BlogPostWithTags,
  type CreateBlogPostInput,
  type UpdateBlogPostInput,
} from "./types";

// Base `content_version` 0 projection for `blog_posts` (columns added by
// migration 034). Declared beside the module that creates and edits posts.
registerContentVersion("blog_posts", 0, [
  "author_id",
  "title",
  "body",
  "visibility",
  "author_type",
  "status",
  "category",
  "world_id",
  "character_id",
  "metadata",
],);

// ── Posts ────────────────────────────────────────────
/**
 * @param db
 * @param input
 * @returns {Promise<BlogPostRow>}
 */
export async function createPost(
  db: Kysely<DB>,
  input: CreateBlogPostInput,
): Promise<BlogPostRow> {
  const id = uid();
  const now = new Date().toISOString();
  const post = {
    id,
    author_id: input.author_id,
    title: input.title,
    body: input.body,
    visibility: input.visibility ?? BlogPostVisibility.Public,
    author_type: input.author_type ?? BlogAuthorType.Human,
    status: input.scheduled_at
      ? BlogPostStatus.Scheduled
      : BlogPostStatus.Draft,
    category: input.category ?? null,
    world_id: input.world_id ?? null,
    character_id: input.character_id ?? null,
    scheduled_at: input.scheduled_at ?? null,
    published_at: null as string | null,
    view_count: 0,
    metadata: jsonStringifyOr(input.metadata ?? {},),
    created_at: now,
    updated_at: now,
  };

  await db.insertInto("blog_posts",).values(post,).execute();
  // Notify followers of new post
  if (post.visibility === BlogPostVisibility.Public || post.visibility === BlogPostVisibility.Followers) {
    const followers = await db
      .selectFrom("blog_follows",)
      .select("follower_id",)
      .where("author_id", "=", post.author_id,)
      .execute();

    for (const f of followers) {
      if (f.follower_id === post.author_id) { continue; }
      await notifyBlogPost(db, {
        userId: f.follower_id,
        postId: post.id,
        title: post.title,
      },);
    }
  }

  if (input.tags?.length) {
    await addTags(db, id, input.tags,);
  }

  return post;
}

/**
 * @param db
 * @param id
 * @returns {Promise<BlogPostWithTags | undefined>}
 */
export async function getPost(
  db: Kysely<DB>,
  id: string,
): Promise<BlogPostWithTags | undefined> {
  const row = (await db
    .selectFrom("blog_posts",)
    .selectAll()
    .where("id", "=", id,)
    .executeTakeFirst()) as BlogPostRow | undefined;

  if (!row) { return undefined; }

  const tags = await getTags(db, id,);
  return { ...row, tags, };
}

/**
 * @param db
 * @param filters
 * @param filters.author_id
 * @param filters.visibility
 * @param filters.status
 * @param filters.category
 * @param filters.world_id
 * @param filters.limit
 * @param filters.offset
 * @param filters.userId
 * @returns {Promise<BlogPostWithTags[]>}
 */
/** Clamp a client-supplied page size to a positive integer ≤ 100, default 20. */
function sanitizeLimit(raw: number | undefined,): number {
  if (raw === undefined || !Number.isInteger(raw,) || raw <= 0) { return 20; }
  return Math.min(raw, 100,);
}

/** Clamp a client-supplied offset to a non-negative integer, default 0. */
function sanitizeOffset(raw: number | undefined,): number {
  if (raw === undefined || !Number.isInteger(raw,) || raw < 0) { return 0; }
  return raw;
}

export async function listPosts(
  db: Kysely<DB>,
  filters: {
    author_id?: string;
    visibility?: BlogPostVisibility;
    status?: BlogPostStatus;
    category?: string;
    world_id?: string;
    limit?: number;
    offset?: number;
    userId?: string;
  },
): Promise<BlogPostWithTags[]> {
  let query = db.selectFrom("blog_posts",).selectAll();

  if (filters.author_id) {
    query = query.where("author_id", "=", filters.author_id,);
  }

  if (filters.visibility) {
    query = query.where("visibility", "=", filters.visibility,);
  }

  if (filters.status) {
    query = query.where("status", "=", filters.status,);
  }

  if (filters.category) {
    query = query.where("category", "=", filters.category,);
  }

  if (filters.world_id) {
    query = query.where("world_id", "=", filters.world_id,);
  }

  // Followers visibility: only show posts from authors the userId follows
  if (filters.visibility === BlogPostVisibility.Followers && filters.userId) {
    query = query.where(
      "blog_posts.author_id",
      "in",
      db.selectFrom("blog_follows",)
        .select("author_id",)
        .where("follower_id", "=", filters.userId,),
    );
  }

  query = query
    .orderBy("created_at", "desc",)
    .limit(sanitizeLimit(filters.limit,),)
    .offset(sanitizeOffset(filters.offset,),);

  const rows = (await query.execute()) as BlogPostRow[];
  if (rows.length === 0) { return []; }

  // Batch-fetch tags to avoid N+1
  const postIds = Array.from(rows, (r,) => r.id,);
  const tagRows = (await db
    .selectFrom("blog_tags",)
    .select(["post_id", "tag",],)
    .where("post_id", "in", postIds,)
    .execute()) as { post_id: string; tag: string }[];

  const tagsByPost = new Map<string, string[]>();
  for (const tr of tagRows) {
    const arr = tagsByPost.get(tr.post_id,) ?? [];
    arr.push(tr.tag,);
    tagsByPost.set(tr.post_id, arr,);
  }

  return Array.from(rows, (row,) => ({
    ...row,
    tags: tagsByPost.get(row.id,) ?? [],
  }),);
}

/**
 * @param db
 * @param id
 * @param input
 * @param callerUserId authenticated user id performing the mutation
 * @param isAdmin       whether the caller may act on any author's post
 * @returns {Promise<BlogPostWithTags | undefined>}
 */
export async function updatePost(
  db: Kysely<DB>,
  id: string,
  input: UpdateBlogPostInput,
  callerUserId: string,
  isAdmin = false,
): Promise<BlogPostWithTags | undefined> {
  const owner = await db
    .selectFrom("blog_posts",)
    .select("author_id",)
    .where("id", "=", id,)
    .executeTakeFirst();

  if (!owner || (owner.author_id !== callerUserId && !isAdmin)) { return undefined; }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (input.title !== undefined) { updates.title = input.title; }
  if (input.body !== undefined) { updates.body = input.body; }
  if (input.visibility !== undefined) { updates.visibility = input.visibility; }
  if (input.status !== undefined) {
    updates.status = input.status;
    if (input.status === BlogPostStatus.Published) {
      updates.published_at = new Date().toISOString();
    }
  }

  if (input.category !== undefined) { updates.category = input.category; }
  if (input.metadata !== undefined) {
    updates.metadata = jsonStringifyOr(input.metadata,);
  }

  // Post + tag rows are one atomic unit: a mid-sequence tag failure must
  // not strand the scalar update without its tags
  // (BUG-service-layer-multi-query-mutations-run-without-transactions).
  await db.transaction().execute(async (trx,) => {
    await trx
      .updateTable("blog_posts",)
      .set(updates,)
      .where("id", "=", id,)
      .execute();

    if (input.tags !== undefined) {
      await clearTags(trx, id,);
      if (input.tags.length > 0) {
        await addTags(trx, id, input.tags,);
      }
    }
  },);

  return getPost(db, id,);
}

export { deletePost, } from "./posts-delete";
export { incrementViewCount, } from "./posts-views";
