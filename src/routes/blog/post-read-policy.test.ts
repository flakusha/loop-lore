// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for the blog post read policy: public+published, author, and
 * admin access, plus the load wrapper's missing-row and denial behaviour.
 */
import { describe, expect, test, } from "bun:test";

import { BlogPostStatus, BlogPostVisibility, } from "../../rpg/blog/service/types";
import type {
  BlogPostStatus as Status,
  BlogPostVisibility as Visibility,
} from "../../rpg/blog/service/types";
import { isReadablePost, loadReadablePost, } from "./post-read-policy";

const AUTHOR = "author-1";
const STRANGER = "stranger-1";

function makePost(
  visibility: Visibility,
  status: Status,
  authorId = AUTHOR,
): { visibility: Visibility; status: Status; author_id: string } {
  return { visibility, status, author_id: authorId, };
}

describe("isReadablePost", () => {
  test("allows any caller to read a public published post", () => {
    const post = makePost(BlogPostVisibility.Public, BlogPostStatus.Published,);
    expect(isReadablePost(post, STRANGER, false,),).toBe(true,);
  });

  test("denies a stranger a public post that is not published", () => {
    const unpublished = [
      BlogPostStatus.Draft,
      BlogPostStatus.Hidden,
      BlogPostStatus.Disabled,
      BlogPostStatus.Scheduled,
    ];

    for (const status of unpublished) {
      const post = makePost(BlogPostVisibility.Public, status,);
      expect(isReadablePost(post, STRANGER, false,),).toBe(false,);
    }
  });

  test("denies a stranger a followers-only or private published post", () => {
    expect(isReadablePost(makePost(BlogPostVisibility.Followers, BlogPostStatus.Published,), STRANGER, false,),).toBe(
      false,
    );

    expect(isReadablePost(makePost(BlogPostVisibility.Private, BlogPostStatus.Published,), STRANGER, false,),).toBe(
      false,
    );
  });

  test("allows the author to read their own non-public or unpublished post", () => {
    expect(
      isReadablePost(makePost(BlogPostVisibility.Private, BlogPostStatus.Draft,), AUTHOR, false,),
    ).toBe(true,);

    expect(
      isReadablePost(makePost(BlogPostVisibility.Followers, BlogPostStatus.Draft,), AUTHOR, false,),
    ).toBe(true,);
  });

  test("allows an admin to read any post", () => {
    expect(isReadablePost(makePost(BlogPostVisibility.Private, BlogPostStatus.Draft,), STRANGER, true,),).toBe(true,);
    expect(isReadablePost(makePost(BlogPostVisibility.Public, BlogPostStatus.Disabled,), STRANGER, true,),).toBe(
      true,
    );
  });
});

describe("loadReadablePost", () => {
  function serviceWith(
    posts: Record<string, { visibility: Visibility; status: Status; author_id: string }>,
    requestedIds: string[] = [],
  ) {
    return {
      getPost: async (id: string,) => {
        requestedIds.push(id,);
        return posts[id];
      },
    };
  }

  const posts = {
    open: makePost(BlogPostVisibility.Public, BlogPostStatus.Published,),
    secret: makePost(BlogPostVisibility.Private, BlogPostStatus.Draft,),
  };

  test("returns the post when the caller may read it", async () => {
    const requested: string[] = [];
    const result = await loadReadablePost(serviceWith(posts, requested,), "open", STRANGER, false,);
    expect(result,).toEqual(posts.open,);
    expect(requested,).toEqual(["open",],);
  });

  test("returns undefined when the caller is denied", async () => {
    const result = await loadReadablePost(serviceWith(posts,), "secret", STRANGER, false,);
    expect(result,).toBeUndefined();
  });

  test("returns the post for its author and for an admin", async () => {
    expect(await loadReadablePost(serviceWith(posts,), "secret", AUTHOR, false,),).toEqual(posts.secret,);
    expect(await loadReadablePost(serviceWith(posts,), "secret", STRANGER, true,),).toEqual(posts.secret,);
  });

  test("returns undefined for a missing row and still asks the service for it", async () => {
    const requested: string[] = [];
    const result = await loadReadablePost(serviceWith(posts, requested,), "missing", STRANGER, true,);
    expect(result,).toBeUndefined();
    expect(requested,).toEqual(["missing",],);
  });
});
