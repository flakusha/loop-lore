// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { mergeReactiveSource, } from "./merge-reactive";

describe("mergeReactiveSource", () => {
  test("copies own data properties and overwrites existing target keys", () => {
    const target: Record<string, unknown> = { a: "old", keep: true, };
    const proto = { inherited: "no", };
    const source = Object.assign(Object.create(proto,), { a: "new", b: 2, },);
    mergeReactiveSource(target, source,);
    expect(target,).toEqual({ a: "new", keep: true, b: 2, },);
  });

  test("preserves getters as live accessors instead of snapshot values", () => {
    let count = 1;
    const source = {
      get double() {
        return count * 2;
      },
    };

    const target: Record<string, unknown> = {};
    mergeReactiveSource(target, source,);
    expect(target["double"],).toBe(2,);
    count = 5;
    expect(target["double"],).toBe(10,);
  });

  test("does not evaluate accessors while merging", () => {
    let reads = 0;
    const source = {
      get lazy() {
        reads += 1;
        return reads;
      },
    };

    const target: Record<string, unknown> = {};
    mergeReactiveSource(target, source,);
    expect(reads,).toBe(0,);
    expect(target["lazy"],).toBe(1,);
    expect(reads,).toBe(1,);
    expect(target["lazy"],).toBe(2,);
  });

  test("copies setters so writes reach the source backing state", () => {
    let stored = 1;
    const source = {
      get value() {
        return stored;
      },
      set value(next: number,) {
        stored = next;
      },
    };

    const target: Record<string, unknown> = {};
    mergeReactiveSource(target, source,);
    target["value"] = 9;
    expect(stored,).toBe(9,);
    expect(target["value"],).toBe(9,);
  });

  test("keeps accessor descriptor flags, including non-enumerable getters", () => {
    const source = {};
    Object.defineProperty(source, "hidden", {
      enumerable: false,
      configurable: true,
      get() {
        return "live";
      },
    },);

    const target: Record<string, unknown> = {};
    mergeReactiveSource(target, source,);
    expect(Object.keys(target,),).not.toContain("hidden",);
    expect(target["hidden"],).toBe("live",);
    expect(Object.getOwnPropertyDescriptor(target, "hidden",)?.enumerable,).toBe(false,);
  });
});
