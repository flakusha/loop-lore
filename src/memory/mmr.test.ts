// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mmrOrder, } from "./mmr";

const vec = (x: number, y: number,): Float32Array => new Float32Array([x, y,],);
const item = (memoryId: string, score: number,) => ({ memoryId, score, });

describe("mmrOrder", () => {
  test("empty and single-item inputs are returned as copies", () => {
    const empty: { memoryId: string; score: number }[] = [];
    expect(mmrOrder(empty, new Map(),),).toEqual([],);
    const single = [item("a", 1,),];
    const result = mmrOrder(single, new Map(),);
    expect(result,).toEqual(single,);
    expect(result,).not.toBe(single,);
  });

  test("lambda 1 preserves relevance order", () => {
    const items = [item("a", 0.9,), item("b", 0.8,), item("c", 0.7,),];
    const vectors = new Map([["a", vec(1, 0,),], ["b", vec(1, 0,),], ["c", vec(0, 1,),],],);
    expect(mmrOrder(items, vectors, 1,).map((m,) => m.memoryId),).toEqual(["a", "b", "c",],);
  });

  test("penalises near-duplicate candidates in favour of diversity", () => {
    // b is slightly less relevant than a but nearly identical; c is less
    // relevant but orthogonal, so MMR should pick c second at lambda 0.5.
    const items = [item("a", 0.9,), item("b", 0.85,), item("c", 0.5,),];
    const vectors = new Map([["a", vec(1, 0,),], ["b", vec(0.99, 0.14,),], ["c", vec(0, 1,),],],);
    expect(mmrOrder(items, vectors, 0.5,).map((m,) => m.memoryId),).toEqual(["a", "c", "b",],);
  });

  test("missing vectors fall back to relevance ordering", () => {
    const items = [item("a", 0.9,), item("b", 0.8,),];
    expect(mmrOrder(items, new Map(), 0.5,).map((m,) => m.memoryId),).toEqual(["a", "b",],);
  });

  test("ties keep input order deterministically", () => {
    const items = [item("a", 0.5,), item("b", 0.5,),];
    const vectors = new Map([["a", vec(1, 0,),], ["b", vec(1, 0,),],],);
    expect(mmrOrder(items, vectors, 0.5,).map((m,) => m.memoryId),).toEqual(["a", "b",],);
  });
});
