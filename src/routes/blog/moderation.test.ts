// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Blog moderation route tests: admin-only comment/post status patches with
 * invalid-status and missing-row branches.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { createComment, } from "../../rpg/blog/service/comments";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertBlogPosts, insertUsers, } from "../../test-utils/insert-helpers";
import { blogModerationRoutes, } from "./moderation";

const BASE = "http://localhost";
const AUTHOR_ID = randomUUID();
const ACTOR_ID = randomUUID();
const ADMIN_ID = randomUUID();
const MEMBER_ID = randomUUID();
const POST_ID = randomUUID();

let db: Kysely<DB>;
let commentId: string;

function appAs(userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: "test-blog-moderation", },)
    .derive(() => ({ userId, userRole, }))
    .use(blogModerationRoutes({ database: db, }, "/api",),) as unknown as Elysia;
}

function patch(app: Elysia, path: string, status: string,): Promise<Response> {
  return (app as unknown as { handle: (r: Request,) => Promise<Response> }).handle(
    new Request(
      `${BASE}${path}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ status, },),
      },
    ),
  );
}

beforeAll(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, `blog-author-${AUTHOR_ID}`, "Author", { id: AUTHOR_ID, } as never,);
  await insertUsers(db, `blog-admin-${ADMIN_ID}`, "Admin", { id: ADMIN_ID, role: "admin", } as never,);
  await insertUsers(db, `blog-member-${MEMBER_ID}`, "Member", { id: MEMBER_ID, } as never,);
  await insertActors(db, "Commenter", { id: ACTOR_ID, user_id: AUTHOR_ID, owner_id: AUTHOR_ID, } as never,);
  await insertBlogPosts(db, AUTHOR_ID, "Title", "Body", { id: POST_ID, },);

  const comment = await createComment(db, { post_id: POST_ID, author_id: ACTOR_ID, body: "hi", },);
  commentId = comment.id;
},);

afterAll(async () => {
  await db.destroy();
},);

describe("blog comment moderation route", () => {
  test("non-admin caller is forbidden", async () => {
    const res = await patch(appAs(MEMBER_ID, "member",), `/api/blog/comments/${commentId}/moderate`, "hidden",);
    expect(res.status,).toBe(403,);
  });

  test("admin caller with an unknown status is rejected", async () => {
    const res = await patch(appAs(ADMIN_ID, "admin",), `/api/blog/comments/${commentId}/moderate`, "bogus",);
    expect(res.status,).toBe(400,);
  });

  test("admin caller hides the comment", async () => {
    const res = await patch(appAs(ADMIN_ID, "admin",), `/api/blog/comments/${commentId}/moderate`, "hidden",);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ success: true, },);

    const row = await db
      .selectFrom("blog_comments",)
      .select("status",)
      .where("id", "=", commentId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("hidden",);
  });

  test("missing comment answers 404", async () => {
    const res = await patch(appAs(ADMIN_ID, "admin",), `/api/blog/comments/${randomUUID()}/moderate`, "hidden",);
    expect(res.status,).toBe(404,);
  });
});

describe("blog post moderation route", () => {
  test("anonymous caller is unauthorized", async () => {
    const res = await patch(appAs(null, null,), `/api/blog/posts/${POST_ID}/moderate`, "published",);
    expect(res.status,).toBe(401,);
  });

  test("non-admin caller is forbidden", async () => {
    const res = await patch(appAs(MEMBER_ID, "member",), `/api/blog/posts/${POST_ID}/moderate`, "published",);
    expect(res.status,).toBe(403,);
  });

  test("admin caller with an unknown status is rejected", async () => {
    const res = await patch(appAs(ADMIN_ID, "admin",), `/api/blog/posts/${POST_ID}/moderate`, "bogus",);
    expect(res.status,).toBe(400,);
  });

  test("admin caller publishes the post", async () => {
    const res = await patch(appAs(ADMIN_ID, "admin",), `/api/blog/posts/${POST_ID}/moderate`, "published",);
    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("blog_posts",)
      .select("status",)
      .where("id", "=", POST_ID,)
      .executeTakeFirst();

    expect(row?.status,).toBe("published",);
  });

  test("missing post answers 404", async () => {
    const res = await patch(appAs(ADMIN_ID, "admin",), `/api/blog/posts/${randomUUID()}/moderate`, "published",);
    expect(res.status,).toBe(404,);
  });
});
