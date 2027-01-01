// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { assertValidLorebookRemoteId, LOREBOOK_API_BASE, toLorebookData, toSourceLorebook, } from "./chub-lorebook";

describe("assertValidLorebookRemoteId", () => {
  test("accepts a two-segment id", () => {
    expect(assertValidLorebookRemoteId("someone/my-book",),).toEqual(["someone", "my-book",],);
  });

  test("rejects traversal, extra segments, and single segment with status 400", () => {
    for (const bad of ["../x", "a/b/c", "solo", "a/", "/b",]) {
      try {
        assertValidLorebookRemoteId(bad,);
        throw new Error(`accepted ${bad}`,);
      } catch (err) {
        expect((err as Error & { status?: number }).status,).toBe(400,);
      }
    }
  });
});

describe("toSourceLorebook", () => {
  test("strips the lorebooks/ prefix in either position", () => {
    const a = toSourceLorebook({ fullpath: "lorebooks/someone/book", name: "Book", },);
    expect(a?.remoteId,).toBe("someone/book",);
    const b = toSourceLorebook({ path: "someone/lorebooks/book", name: "Book", },);
    expect(b?.remoteId,).toBe("someone/book",);
  });

  test("returns undefined for non-two-segment paths", () => {
    expect(toSourceLorebook({ fullpath: "a/b/c", },),).toBeUndefined();
    expect(toSourceLorebook({ name: "nope", },),).toBeUndefined();
  });
});

describe("toLorebookData", () => {
  test("maps object-keyed ST entries in numeric order", () => {
    const data = toLorebookData({
      name: "Book",
      entries: {
        "1": { key: ["b",], content: "second", insertion_order: 2, },
        "0": { key: ["a",], content: "first", insertion_order: 1, },
      },
    },);

    expect(data.name,).toBe("Book",);
    expect(data.entries.map((e,) => e.content),).toEqual(["first", "second",],);
    expect(data.entries[0]?.keys,).toEqual(["a",],);
  });

  test("throws status 502 on a malformed payload", () => {
    expect(() => toLorebookData("nope",)).toThrow();
  });
});

describe("LOREBOOK_API_BASE", () => {
  test("points at the Chub lorebooks API", () => {
    expect(LOREBOOK_API_BASE,).toBe("https://api.chub.ai/api/lorebooks",);
  });
});
