// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { normalizeSourceQuery, } from "./normalize-query";

describe("normalizeSourceQuery", () => {
  test("normalizes page/tag defaults and copies arrays", () => {
    const tags = ["a",];
    const out = normalizeSourceQuery(
      { q: " elf ", tags, page: 0, pageSize: 999, nsfw: true, sort: "hot", },
      "trim-empty",
    );

    expect(out,).toEqual({
      q: " elf ",
      page: 1,
      pageSize: 48,
      nsfw: true,
      tags: ["a",],
      excludeTags: [],
      sort: "hot",
    },);

    expect(out.tags,).not.toBe(tags,);
  });

  test("drops blank q in trim-empty mode and preserves passthrough", () => {
    expect(normalizeSourceQuery({ q: "   ", }, "trim-empty",).q,).toBeUndefined();
    expect(normalizeSourceQuery({ q: "   ", }, "passthrough",).q,).toBe("   ",);
  });
});
