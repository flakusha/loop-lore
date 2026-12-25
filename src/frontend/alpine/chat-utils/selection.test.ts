// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { clearSelection, reduceSelection, selectAllVisible, } from "./selection";

const VISIBLE = ["a", "b", "c", "d",];

describe("reduceSelection", () => {
  test("plain toggle adds and moves anchor", () => {
    const r = reduceSelection([], null, VISIBLE, false, "b",);
    expect(r.ids,).toEqual(["b",],);
    expect(r.anchor,).toBe("b",);
  });

  test("plain toggle removes", () => {
    const r = reduceSelection(["b",], "b", VISIBLE, false, "b",);
    expect(r.ids,).toEqual([],);
    expect(r.anchor,).toBe("b",);
  });

  test("shift range forward keeps anchor", () => {
    const r = reduceSelection(["a",], "a", VISIBLE, true, "c",);
    expect(r.ids,).toEqual(["a", "b", "c",],);
    expect(r.anchor,).toBe("a",);
  });

  test("shift range backward", () => {
    const r = reduceSelection(["d",], "d", VISIBLE, true, "b",);
    expect(r.ids,).toEqual(["d", "b", "c",],);
  });

  test("shift without anchor toggles", () => {
    const r = reduceSelection([], null, VISIBLE, true, "c",);
    expect(r.ids,).toEqual(["c",],);
  });

  test("empty clicked id is no-op", () => {
    const r = reduceSelection(["a",], "a", VISIBLE, false, undefined,);
    expect(r.ids,).toEqual(["a",],);
    expect(r.anchor,).toBe("a",);
  });
});

describe("selectAllVisible", () => {
  test("dedupes", () => {
    expect(selectAllVisible(["a", "b", "a",],),).toEqual(["a", "b",],);
  });
});

describe("clearSelection", () => {
  test("returns empty", () => {
    expect(clearSelection(),).toEqual([],);
  });
});
