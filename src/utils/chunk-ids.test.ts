// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { chunkIds, } from "./chunk-ids";

describe("chunkIds", () => {
  test("splits ids into fixed-size chunks", () => {
    expect(chunkIds(["a", "b", "c", "d", "e",], 2,),).toEqual([["a", "b",], ["c", "d",], ["e",],],);
    expect(chunkIds([], 3,),).toEqual([],);
  });
});
