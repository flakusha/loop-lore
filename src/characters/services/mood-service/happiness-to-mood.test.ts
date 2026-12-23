// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the happiness → mood label mapping.
 *
 * Covers every band boundary the implementation branches on, including the
 * inclusive lower edges and the fallthrough floor.
 */

import { describe, expect, test, } from "bun:test";
import { happinessToMood, } from "./happiness-to-mood";

describe("happinessToMood", () => {
  test("maps the ecstatic band from its inclusive lower edge", () => {
    expect(happinessToMood(80,),).toBe("ecstatic",);
    expect(happinessToMood(100,),).toBe("ecstatic",);
  });

  test("maps the happy band below the ecstatic edge", () => {
    expect(happinessToMood(79,),).toBe("happy",);
    expect(happinessToMood(60,),).toBe("happy",);
  });

  test("maps the neutral band below the happy edge", () => {
    expect(happinessToMood(59,),).toBe("neutral",);
    expect(happinessToMood(45,),).toBe("neutral",);
  });

  test("maps the sad band below the neutral edge", () => {
    expect(happinessToMood(44,),).toBe("sad",);
    expect(happinessToMood(25,),).toBe("sad",);
  });

  test("maps everything below the sad edge to miserable", () => {
    expect(happinessToMood(24,),).toBe("miserable",);
    expect(happinessToMood(0,),).toBe("miserable",);
  });

  test("keeps five distinct bands across the full range", () => {
    const labels = [100, 70, 50, 30, 10,].map((h,) => happinessToMood(h,));
    expect(new Set(labels,).size,).toBe(5,);
  });
});
