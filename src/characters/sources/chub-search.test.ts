// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { AVATAR_BASE, normalizeQuery, toSourceCharacter, } from "./chub-search";

describe("normalizeQuery", () => {
  test("defaults page/pageSize/nsfw when absent", () => {
    const q = normalizeQuery({},);
    expect(q.page,).toBe(1,);
    expect(q.pageSize,).toBe(24,);
    expect(q.nsfw,).toBe(false,);
    expect(q.tags,).toEqual([],);
    expect(q.excludeTags,).toEqual([],);
  });

  test("clamps pageSize to the 48 ceiling and copies tag lists", () => {
    const tags = ["a",];
    const q = normalizeQuery({ pageSize: 500, tags, nsfw: true, },);
    expect(q.pageSize,).toBe(48,);
    expect(q.nsfw,).toBe(true,);
    expect(q.tags,).toEqual(["a",],);
    expect(q.tags,).not.toBe(tags,);
  });
});

describe("toSourceCharacter", () => {
  test("returns undefined without a fullPath", () => {
    expect(toSourceCharacter({ name: "x", },),).toBeUndefined();
  });

  test("maps a search node incl. avatar URL on the charhub CDN", () => {
    const item = toSourceCharacter({
      fullPath: "someone/card-1",
      name: "Card One",
      creator: { name: "someone", },
      description: "hi",
      topics: ["t1", 42,],
      nsfw: true,
      download_count: 7,
    },);

    expect(item?.provider,).toBe("chub",);
    expect(item?.remoteId,).toBe("someone/card-1",);
    expect(item?.name,).toBe("Card One",);
    expect(item?.creator,).toBe("someone",);
    expect(item?.tags,).toEqual(["t1",],);
    expect(item?.nsfw,).toBe(true,);
    expect(item?.downloads,).toBe(7,);
    expect(item?.avatarUrl,).toBe(`${AVATAR_BASE}/someone/card-1/avatar.webp`,);
  });
});
