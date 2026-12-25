// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { BattleLogCache, parseBattlePointer, } from "./battle-pointer";

describe("parseBattlePointer", () => {
  it("reads a v1 pointer with a non-empty id", () => {
    expect(parseBattlePointer(JSON.stringify({ battle: { id: "b-1", v: 1, }, },),),).toEqual({ id: "b-1", },);
  });

  it("treats absent, malformed, wrong-version and wrong-shape metadata as no pointer", () => {
    const rejected: unknown[] = [
      undefined,
      null,
      "",
      "not json",
      "[]",
      '"x"',
      "null",
      JSON.stringify({ battle: null, },),
      JSON.stringify({ battle: "b-1", },),
      JSON.stringify({ battle: { id: "b-1", v: 2, }, },),
      JSON.stringify({ battle: { id: "", v: 1, }, },),
      JSON.stringify({ battle: { id: 7, v: 1, }, },),
      JSON.stringify({ other: { id: "b-1", v: 1, }, },),
      { battle: { id: "b-1", v: 1, }, },
    ];

    for (const raw of rejected) { expect(parseBattlePointer(raw,),).toBeNull(); }
  });
});

describe("BattleLogCache", () => {
  it("walks not-requested -> loading -> loaded and fetches only once", () => {
    const cache = new BattleLogCache();
    expect(cache.get("b-1",),).toEqual({ status: "not-requested", },);

    expect(cache.begin("b-1",),).toBe(true,);
    expect(cache.get("b-1",),).toEqual({ status: "loading", },);
    expect(cache.begin("b-1",),).toBe(false,);

    cache.finish("b-1", { battleId: "b-1", },);
    expect(cache.get("b-1",).status,).toBe("loaded",);
    expect(cache.begin("b-1",),).toBe(false,);
  });

  it("keeps a failure terminal until the chat is cleared", () => {
    const cache = new BattleLogCache();
    cache.begin("b-1",);
    cache.fail("b-1", "HTTP 404",);
    expect(cache.get("b-1",),).toEqual({ status: "failed", message: "HTTP 404", },);
    expect(cache.begin("b-1",),).toBe(false,);

    cache.clear();
    expect(cache.get("b-1",).status,).toBe("not-requested",);
    expect(cache.begin("b-1",),).toBe(true,);
  });
});
