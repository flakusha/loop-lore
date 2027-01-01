// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { parseHitDie, } from "./result.js";
import { DEFAULT_HIT_DIE, } from "./types.js";

describe("parseHitDie", () => {
  test("parses the die field", () => {
    expect(parseHitDie(`{"die":10}`,),).toBe(10,);
  });

  test("parses the hitDie alias", () => {
    expect(parseHitDie(`{"hitDie":12}`,),).toBe(12,);
  });

  test("prefers die over hitDie", () => {
    expect(parseHitDie(`{"die":10,"hitDie":6}`,),).toBe(10,);
  });

  test("floors fractional die sizes", () => {
    expect(parseHitDie(`{"die":12.9}`,),).toBe(12,);
  });

  test("accepts the minimum die size of 1", () => {
    expect(parseHitDie(`{"die":1}`,),).toBe(1,);
  });

  test("defaults on the empty-object column default", () => {
    expect(parseHitDie(`{}`,),).toBe(DEFAULT_HIT_DIE,);
  });

  test("defaults on zero and negative die sizes", () => {
    expect(parseHitDie(`{"die":0}`,),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie(`{"die":-4}`,),).toBe(DEFAULT_HIT_DIE,);
  });

  test("defaults on non-numeric die values", () => {
    expect(parseHitDie(`{"die":"10"}`,),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie(`{"die":null}`,),).toBe(DEFAULT_HIT_DIE,);
  });

  test("defaults on malformed hit-die strings", () => {
    expect(parseHitDie("",),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie("1d8",),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie("d12",),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie("2d6+1",),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie("not json at all",),).toBe(DEFAULT_HIT_DIE,);
    expect(parseHitDie("[1,2,3]",),).toBe(DEFAULT_HIT_DIE,);
  });
});
