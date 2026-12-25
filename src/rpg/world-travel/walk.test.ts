// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { type PartyRow, walk, } from "./walk";

function party(overrides: Partial<PartyRow> = {},): PartyRow {
  return {
    id: "party-1",
    route: '["A","B","C"]',
    route_index: 0,
    steps_per_tick: 1,
    travel_progress: 0,
    blocked_until_tick: 0,
    ...overrides,
  };
}

describe("walk", () => {
  test("crosses one edge at whole speed and claims the destination", () => {
    const claims = new Set<string>();
    const step = walk(party(), ["A", "B", "C",], claims,);
    expect(step,).toEqual({ edges: 1, routeIndex: 1, progress: 0, locationId: "B", settled: false, },);
    expect(claims.has("B",),).toBe(true,);
    expect(claims.has("A",),).toBe(false,);
    expect(claims.has("C",),).toBe(false,);
  });

  test("accumulates fractional speed across ticks", () => {
    const claims = new Set<string>();
    const slow = walk(party({ travel_progress: 0.4, steps_per_tick: 0.5, },), ["A", "B",], claims,);
    expect(slow.edges,).toBe(0,);
    expect(slow.routeIndex,).toBe(0,);
    expect(slow.progress,).toBeCloseTo(0.9, 10,);
    expect(slow.locationId,).toBe("A",);
    expect(slow.settled,).toBe(false,);
    expect(claims.size,).toBe(0,);

    const next = walk(party({ travel_progress: 0.9, steps_per_tick: 0.5, },), ["A", "B",], claims,);
    expect(next.edges,).toBe(1,);
    expect(next.routeIndex,).toBe(1,);
    expect(next.progress,).toBeCloseTo(0.4, 10,);
    expect(next.locationId,).toBe("B",);
    expect(next.settled,).toBe(true,);
    expect(claims.has("B",),).toBe(true,);
  });

  test("walks several edges when speed exceeds one", () => {
    const claims = new Set<string>();
    const step = walk(party({ steps_per_tick: 2.5, },), ["A", "B", "C", "D",], claims,);
    expect(step.edges,).toBe(2,);
    expect(step.routeIndex,).toBe(2,);
    expect(step.progress,).toBeCloseTo(0.5, 10,);
    expect(step.locationId,).toBe("C",);
    expect(step.settled,).toBe(false,);
    expect([...claims,],).toEqual(["B", "C",],);
  });

  test("stops at an already-claimed destination without traversing it", () => {
    const claims = new Set<string>(["C",],);
    const step = walk(party({ steps_per_tick: 3, },), ["A", "B", "C", "D",], claims,);
    expect(step,).toEqual({ edges: 1, routeIndex: 1, progress: 2, locationId: "B", settled: false, },);
    expect(claims.has("B",),).toBe(true,);
    expect(claims.has("D",),).toBe(false,);
  });

  test("settles at the last route location and stops spending carried distance", () => {
    const claims = new Set<string>();
    const step = walk(party({ steps_per_tick: 5, },), ["A", "B",], claims,);
    expect(step,).toEqual({ edges: 1, routeIndex: 1, progress: 4, locationId: "B", settled: true, },);
    expect(claims.has("B",),).toBe(true,);
  });
});
