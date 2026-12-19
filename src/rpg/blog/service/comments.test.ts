import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, resetTestDb, } from "../../../test-utils/create-test-db";
import { insertActors, insertBlogPosts, insertUsers, } from "../../../test-utils/insert-helpers";
import {
  createComment,
  getComment,
  listComments,
  listCommentsThreaded,
  moderateComment,
} from "./comments";

createLogger({ level: "error", },);

let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  const testDb = await createTestDb();
  db = testDb.db;
  sqlite = testDb.sqlite;
},);

afterAll(async () => {
  await db.destroy();
},);

beforeEach(async () => {
  resetTestDb(sqlite,);
  await insertUsers(db, "author", "Author", { id: "user-author", },);
  await insertActors(db, "Commenter", { id: "actor-commenter", },);
  await insertBlogPosts(db, "user-author", "Title", "Body", { id: "post-1", },);
},);

describe("blog comments", () => {
  test("createComment round-trips the comment row", async () => {
    const comment = await createComment(db, {
      post_id: "post-1",
      author_id: "actor-commenter",
      body: "First!",
    },);

    expect(comment.post_id,).toBe("post-1",);
    expect(comment.author_id,).toBe("actor-commenter",);
    expect(comment.body,).toBe("First!",);
    expect(comment.status,).toBe("visible",);
    expect(comment.parent_comment_id,).toBeNull();
    expect(typeof comment.id,).toBe("string",);

    const row = await db
      .selectFrom("blog_comments",)
      .selectAll()
      .where("id", "=", comment.id,)
      .executeTakeFirstOrThrow();

    expect(row.post_id,).toBe("post-1",);
    expect(row.author_id,).toBe("actor-commenter",);
    expect(row.body,).toBe("First!",);
    expect(row.status,).toBe("visible",);
    expect(row.parent_comment_id,).toBeNull();
  });

  test("createComment with a parent links the reply", async () => {
    const parent = await createComment(db, {
      post_id: "post-1",
      author_id: "actor-commenter",
      body: "Parent",
    },);

    const reply = await createComment(db, {
      post_id: "post-1",
      author_id: "actor-commenter",
      body: "Reply",
      parent_comment_id: parent.id,
    },);

    expect(reply.parent_comment_id,).toBe(parent.id,);

    const row = await db
      .selectFrom("blog_comments",)
      .selectAll()
      .where("id", "=", reply.id,)
      .executeTakeFirstOrThrow();

    expect(row.post_id,).toBe("post-1",);
    expect(row.author_id,).toBe("actor-commenter",);
    expect(row.body,).toBe("Reply",);
    expect(row.parent_comment_id,).toBe(parent.id,);
    expect(row.status,).toBe("visible",);
  });

  test("comment by another author notifies the post author by name", async () => {
    await createComment(db, {
      post_id: "post-1",
      author_id: "actor-commenter",
      body: "Nice post",
    },);

    const rows = await db
      .selectFrom("notifications",)
      .selectAll()
      .where("user_id", "=", "user-author",)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]?.type,).toBe("blog_comment",);
    expect(rows[0]?.title,).toBe("Commenter commented on your post",);
    expect(rows[0]?.data ?? "",).toContain("post-1",);
  });

  test("comment by the post author sends no notification", async () => {
    await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "My own note",
    },);

    const rows = await db
      .selectFrom("notifications",)
      .selectAll()
      .where("user_id", "=", "user-author",)
      .execute();

    expect(rows,).toEqual([],);
  });

  test("comment by an unknown actor falls back to Someone", async () => {
    await createComment(db, {
      post_id: "post-1",
      author_id: "actor-ghost",
      body: "Boo",
    },);

    const rows = await db
      .selectFrom("notifications",)
      .selectAll()
      .where("user_id", "=", "user-author",)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]?.title,).toBe("Someone commented on your post",);
  });

  test("listComments returns empty list for a post with no comments", async () => {
    expect(await listComments(db, "post-1",),).toEqual([],);
  });

  test("listComments returns every visible comment", async () => {
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "One", },);
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "Two", },);
    const rows = await listComments(db, "post-1",);
    expect(rows.map((c,) => c.body).toSorted(),).toEqual(["One", "Two",],);
  });

  test("listComments honors limit and offset", async () => {
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "One", },);
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "Two", },);
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "Three", },);
    expect((await listComments(db, "post-1", { limit: 2, },)).length,).toBe(2,);
    expect((await listComments(db, "post-1", { limit: 2, offset: 2, },)).length,).toBe(1,);
  });

  test("listComments excludes deleted comments but keeps hidden ones", async () => {
    const gone = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Gone",
    },);

    const flagged = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Flagged",
    },);

    expect(await moderateComment(db, gone.id, "deleted", { userId: "user-author", role: "user", },),).toBeTrue();
    expect(await moderateComment(db, flagged.id, "hidden", { userId: "user-author", role: "user", },),).toBeTrue();
    const rows = await listComments(db, "post-1",);
    expect(rows.map((c,) => c.body),).toEqual(["Flagged",],);
  });

  test("getComment finds a comment and misses unknown and deleted ones", async () => {
    const comment = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Hello",
    },);

    expect((await getComment(db, comment.id,))?.body,).toBe("Hello",);
    expect(await getComment(db, "comment-missing",),).toBeUndefined();
    await moderateComment(db, comment.id, "deleted", { userId: "user-author", role: "user", },);
    expect(await getComment(db, comment.id,),).toBeUndefined();
  });

  test("moderateComment on a missing comment returns false", async () => {
    expect(await moderateComment(db, "comment-missing", "hidden", { userId: "user-author", role: "user", },),)
      .toBeFalse();
  });

  test("moderateComment rejects a caller who is neither author nor moderator (IDOR guard)", async () => {
    await insertUsers(db, "Stranger", "Stranger", { id: "user-stranger", },);
    const comment = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Locked",
    },);

    // Stranger is neither post author, comment author, nor a moderator.
    const ok = await moderateComment(db, comment.id, "deleted", {
      userId: "user-stranger",
      role: "user",
    },);

    expect(ok,).toBeFalse();
    expect((await getComment(db, comment.id,))?.status,).toBe("visible",);
  });

  test("moderateComment allows a moderator to act on any comment", async () => {
    await insertUsers(db, "Mod", "Mod", { id: "user-mod", },);
    const comment = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Off-topic",
    },);

    const ok = await moderateComment(db, comment.id, "hidden", {
      userId: "user-mod",
      role: "moderator",
    },);

    expect(ok,).toBeTrue();
    expect((await getComment(db, comment.id,))?.status,).toBe("hidden",);
  });

  test("listCommentsThreaded nests replies under parents", async () => {
    const rootA = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Root A",
    },);

    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "Root B", },);
    const reply = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Reply to A",
      parent_comment_id: rootA.id,
    },);

    await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Nested",
      parent_comment_id: reply.id,
    },);

    const tree = await listCommentsThreaded(db, "post-1",);
    expect(tree.map((c,) => c.body).toSorted(),).toEqual(["Root A", "Root B",],);
    const nodeA = tree.find((c,) => c.body === "Root A");
    expect(nodeA?.children.map((c,) => c.body),).toEqual(["Reply to A",],);
    expect(nodeA?.children[0]?.children.map((c,) => c.body),).toEqual(["Nested",],);
    expect(tree.find((c,) => c.body === "Root B")?.children,).toEqual([],);
  });

  test("listCommentsThreaded pages over roots and returns every reply exactly once", async () => {
    const rootA = await createComment(db, { post_id: "post-1", author_id: "user-author", body: "Root A", },);
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "A1", parent_comment_id: rootA.id, },);
    const rootB = await createComment(db, { post_id: "post-1", author_id: "user-author", body: "Root B", },);
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "A2", parent_comment_id: rootA.id, },);
    await createComment(db, { post_id: "post-1", author_id: "user-author", body: "B1", parent_comment_id: rootB.id, },);

    // Distinct timestamps: the roots are paged, so their order must be stable.
    await db.updateTable("blog_comments",).set({ created_at: "2026-01-01 00:00:01", },).where("id", "=", rootA.id,)
      .execute();

    await db.updateTable("blog_comments",).set({ created_at: "2026-01-01 00:00:02", },).where("id", "=", rootB.id,)
      .execute();

    const pages: Awaited<ReturnType<typeof listCommentsThreaded>>[] = [];
    for (const offset of [0, 1, 2,]) {
      pages.push(await listCommentsThreaded(db, "post-1", { limit: 1, offset, },),);
    }

    const bodies = pages.flatMap((page,) =>
      page.flatMap((root,) => [root.body, ...root.children.map((child,) => child.body),])
    );

    // Every comment shows up exactly once across the pages: a reply whose
    // root sits on another page must not be dropped.
    expect(bodies.toSorted(),).toEqual(["A1", "A2", "B1", "Root A", "Root B",].toSorted(),);
  });

  test("listCommentsThreaded excludes deleted comments", async () => {
    const comment = await createComment(db, {
      post_id: "post-1",
      author_id: "user-author",
      body: "Doomed",
    },);

    await moderateComment(db, comment.id, "deleted", { userId: "user-author", role: "user", },);
    expect(await listCommentsThreaded(db, "post-1",),).toEqual([],);
  });
});
