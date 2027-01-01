// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds regression tests for the blog and nsfw request bodies (finding E-12
 * follow-up): every user-supplied `t.String` request field carries a
 * `maxLength` (and `minLength: 1` where an empty value is meaningless).
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import {
  BlogCommentCreateBody,
  BlogPostCreateBody,
  BlogPostStatusBody,
  BlogPostUpdateBody,
} from "./blog";
import {
  NsfwConsentBody,
  NsfwEncounterCreateBody,
  NsfwIntimacyActionBody,
  NsfwSeductionAttemptBody,
} from "./nsfw";

/**
 * Fixed-length probe string shared by the cap / cap+1 assertions below.
 * @param length
 */
function str(length: number,): string {
  return "x".repeat(length,);
}

describe("BlogPostCreateBody bounds", () => {
  const base = { title: "t", body: "b", };

  test("accepts title at the 255-char name cap and body at the 20_000-char cap", () => {
    expect(Value.Check(BlogPostCreateBody, { ...base, title: str(255,), body: str(20_000,), },),).toBe(true,);
  });

  test("rejects an oversized title or body", () => {
    expect(Value.Check(BlogPostCreateBody, { ...base, title: str(256,), },),).toBe(false,);
    expect(Value.Check(BlogPostCreateBody, { ...base, body: str(20_001,), },),).toBe(false,);
  });

  test("accepts visibility and category at the 64-char cap", () => {
    expect(Value.Check(BlogPostCreateBody, { ...base, visibility: str(64,), category: str(64,), },),).toBe(true,);
  });

  test("rejects visibility or category above the 64-char cap", () => {
    expect(Value.Check(BlogPostCreateBody, { ...base, visibility: str(65,), },),).toBe(false,);
    expect(Value.Check(BlogPostCreateBody, { ...base, category: str(65,), },),).toBe(false,);
  });
});

describe("BlogPostUpdateBody bounds", () => {
  test("accepts fields at their caps", () => {
    expect(
      Value.Check(BlogPostUpdateBody, {
        title: str(255,),
        body: str(20_000,),
        visibility: str(64,),
        category: str(64,),
        status: str(64,),
      },),
    ).toBe(true,);
  });

  test("rejects fields above their caps", () => {
    expect(Value.Check(BlogPostUpdateBody, { title: str(256,), },),).toBe(false,);
    expect(Value.Check(BlogPostUpdateBody, { body: str(20_001,), },),).toBe(false,);
    expect(Value.Check(BlogPostUpdateBody, { visibility: str(65,), },),).toBe(false,);
    expect(Value.Check(BlogPostUpdateBody, { category: str(65,), },),).toBe(false,);
    expect(Value.Check(BlogPostUpdateBody, { status: str(65,), },),).toBe(false,);
  });
});

describe("BlogPostStatusBody bounds", () => {
  test("accepts status at the 64-char cap", () => {
    expect(Value.Check(BlogPostStatusBody, { status: str(64,), },),).toBe(true,);
  });

  test("rejects status above the 64-char cap", () => {
    expect(Value.Check(BlogPostStatusBody, { status: str(65,), },),).toBe(false,);
  });
});

describe("BlogCommentCreateBody bounds", () => {
  test("accepts a comment body at the 5000-char cap", () => {
    expect(Value.Check(BlogCommentCreateBody, { body: str(5000,), },),).toBe(true,);
  });

  test("rejects a comment body above the 5000-char cap", () => {
    expect(Value.Check(BlogCommentCreateBody, { body: str(5001,), },),).toBe(false,);
  });
});

describe("NsfwIntimacyActionBody id bounds", () => {
  const base = {
    chatId: "c",
    actorId: "a",
    targetActorId: "t",
    actionId: "act",
    actionName: "name",
    actionType: "verbal",
    delta: 1,
  };

  test("accepts id fields at the 36-char cap", () => {
    expect(
      Value.Check(NsfwIntimacyActionBody, {
        ...base,
        chatId: str(36,),
        actorId: str(36,),
        targetActorId: str(36,),
        worldId: str(36,),
      },),
    ).toBe(true,);
  });

  test("rejects id fields above the 36-char cap", () => {
    expect(Value.Check(NsfwIntimacyActionBody, { ...base, chatId: str(37,), },),).toBe(false,);
    expect(Value.Check(NsfwIntimacyActionBody, { ...base, actorId: str(37,), },),).toBe(false,);
    expect(Value.Check(NsfwIntimacyActionBody, { ...base, targetActorId: str(37,), },),).toBe(false,);
    expect(Value.Check(NsfwIntimacyActionBody, { ...base, worldId: str(37,), },),).toBe(false,);
  });
});

describe("NsfwSeductionAttemptBody id bounds", () => {
  const base = {
    chatId: "c",
    actorId: "a",
    targetId: "t",
    skillCategory: "foreplay",
    approach: "witty",
  };

  test("accepts id fields at the 36-char cap", () => {
    expect(Value.Check(NsfwSeductionAttemptBody, { ...base, chatId: str(36,), worldId: str(36,), },),).toBe(true,);
  });

  test("rejects id fields above the 36-char cap", () => {
    expect(Value.Check(NsfwSeductionAttemptBody, { ...base, targetId: str(37,), },),).toBe(false,);
    expect(Value.Check(NsfwSeductionAttemptBody, { ...base, worldId: str(37,), },),).toBe(false,);
  });
});

describe("NsfwEncounterCreateBody bounds", () => {
  const base = { chatId: "c", actorId: "a", participants: ["p",], };

  test("accepts ids and participants at the 36-char cap", () => {
    expect(
      Value.Check(NsfwEncounterCreateBody, {
        ...base,
        chatId: str(36,),
        actorId: str(36,),
        locationId: str(36,),
        participants: [str(36,),],
      },),
    ).toBe(true,);
  });

  test("rejects ids or participant items above the 36-char cap", () => {
    expect(Value.Check(NsfwEncounterCreateBody, { ...base, locationId: str(37,), },),).toBe(false,);
    expect(Value.Check(NsfwEncounterCreateBody, { ...base, participants: [str(37,),], },),).toBe(false,);
  });
});

describe("NsfwConsentBody id bounds", () => {
  test("accepts chatId at the 36-char cap", () => {
    expect(Value.Check(NsfwConsentBody, { chatId: str(36,), action: "given", },),).toBe(true,);
  });

  test("rejects chatId above the 36-char cap", () => {
    expect(Value.Check(NsfwConsentBody, { chatId: str(37,), action: "given", },),).toBe(false,);
  });
});
