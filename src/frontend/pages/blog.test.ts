// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "../alpine/i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { blogStore, } from "../alpine/blog";
import "./blog";

const realFetch = globalThis.fetch;

let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;
const urls: string[] = [];

/** The slice of the blogPage state these tests drive. */
interface BlogPageUnderTest {
  isAdmin: boolean;
  selectedPostId: string | null;
  loadRole(): Promise<void>;
  setAuthor(authorId: string | null,): Promise<void>;
  moderateComment(id: string, status: "visible" | "hidden" | "deleted",): Promise<void>;
  moderatePost(id: string, status: "draft" | "published" | "hidden" | "disabled",): Promise<void>;
}

function page(): BlogPageUnderTest {
  const state: unknown = globalThis.blogPage();
  return state as BlogPageUnderTest;
}

beforeEach(() => {
  globalThis.fetch = ((url: string | URL | Request, opts?: RequestInit,) => {
    const href = String(url,);
    urls.push(href,);
    if (fetchHandler) { return Promise.resolve(fetchHandler(href, opts ?? {},),); }
    return Promise.resolve(Response.json({}, { status: 200, },),);
  }) as typeof fetch;

  blogStore._blogPosts = [];
  blogStore._blogPost = null;
  blogStore._blogComments = [];
  blogStore._blogAuthor = null;
  blogStore._blogError = "";
},);

afterEach(() => {
  fetchHandler = null;
  urls.length = 0;
  globalThis.fetch = realFetch;
  blogStore._blogAuthor = null;
  blogStore._blogError = "";
},);

describe("blogPage — author filter and moderation", () => {
  test("loadRole derives isAdmin from /auth/me role", async () => {
    fetchHandler = () => Response.json({ role: "admin", }, { status: 200, },);
    const admin = page();
    await admin.loadRole();
    expect(admin.isAdmin,).toBe(true,);

    fetchHandler = () => Response.json({ role: "member", }, { status: 200, },);
    const member = page();
    await member.loadRole();
    expect(member.isAdmin,).toBe(false,);
  });

  test("setAuthor reloads posts through the author_id list branch", async () => {
    fetchHandler = () => Response.json({ posts: [], }, { status: 200, },);
    await page().setAuthor("a9",);
    expect(urls,).toContain("/api/v1/blog/posts?author_id=a9",);
    expect(blogStore._blogAuthor,).toBe("a9",);
  });

  test("moderateComment wrapper PATCHes then reloads the comment list", async () => {
    fetchHandler = (url,) =>
      url.includes("/moderate",)
        ? Response.json({ success: true, }, { status: 200, },)
        : Response.json({ comments: [], }, { status: 200, },);

    const state = page();
    state.selectedPostId = "p1";
    await state.moderateComment("c1", "hidden",);
    expect(urls,).toContain("/api/v1/blog/comments/c1/moderate",);
    expect(urls,).toContain("/api/v1/blog/posts/p1/comments",);
  });

  test("moderatePost wrapper PATCHes then reloads the post list", async () => {
    fetchHandler = (url,) =>
      url.includes("/moderate",)
        ? Response.json({ success: true, }, { status: 200, },)
        : Response.json({ posts: [], }, { status: 200, },);

    await page().moderatePost("p1", "draft",);
    expect(urls,).toContain("/api/v1/blog/posts/p1/moderate",);
    expect(urls.filter((u,) => u === "/api/v1/blog/posts").length,).toBe(1,);
  });
});
