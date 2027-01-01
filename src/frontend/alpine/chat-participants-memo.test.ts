// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for chat-participants-memo.ts — the per-state memo entry behind the
 * participants-panel filtered getters.
 */
import { describe, expect, test, } from "bun:test";
import { filteredMemo, memoFor, } from "./chat-participants-memo";

describe("memoFor", () => {
  test("creates one empty entry per state object and returns it again afterwards", () => {
    const state = {};
    expect(filteredMemo.has(state,),).toBe(false,);

    const first = memoFor(state,);
    expect(first,).toEqual({
      participants: [],
      availableActors: [],
      query: "",
      kind: "",
      memberKind: "",
      availableRows: null,
      participantRows: null,
    },);

    expect(memoFor(state,),).toBe(first,);
    expect(filteredMemo.get(state,),).toBe(first,);
  });

  test("keeps separate entries for separate state objects", () => {
    const a = {};
    const b = {};

    expect(memoFor(a,),).not.toBe(memoFor(b,),);

    memoFor(a,).query = "alice";
    expect(memoFor(b,).query,).toBe("",);
  });
});
