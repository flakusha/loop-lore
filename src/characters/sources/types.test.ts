// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { isLorebookSource, } from "./types";
import type { CharacterSource, SourcePage, } from "./types";

const page: SourcePage = { items: [], total: 0, page: 1, pageSize: 20, };

function baseSource(overrides: Partial<CharacterSource> = {},): CharacterSource {
  return {
    id: "fake",
    hosts: ["example.test",],
    health: () => "ok",
    search: async () => page,
    download: async () => Buffer.from("{}",),
    ...overrides,
  };
}

describe("isLorebookSource", () => {
  test("true when both lorebook methods are functions", () => {
    const source = baseSource({
      searchLorebooks: async () => page,
      downloadLorebook: async () => ({ name: "book", entries: [], }),
    } as Partial<CharacterSource>,);

    expect(isLorebookSource(source,),).toBe(true,);
  });

  test("false for a plain character source", () => {
    expect(isLorebookSource(baseSource(),),).toBe(false,);
  });

  test("false when only one lorebook method is present", () => {
    const partial = baseSource({ searchLorebooks: async () => page, } as Partial<CharacterSource>,);
    expect(isLorebookSource(partial,),).toBe(false,);
  });
});
