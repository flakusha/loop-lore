// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { DISCOVERY_THRESHOLD, EXPLORE_GAIN, type ProgressRow, recompute, } from "./progress";

function row(overrides: Partial<ProgressRow> = {},): ProgressRow {
  return {
    location_id: "loc-1",
    actor_id: "actor-1",
    progress: 0,
    last_explored_tick: 0,
    discovered: 0,
    ...overrides,
  };
}

describe("recompute", () => {
  test("adds net exploration gain for one elapsed tick while present", () => {
    const out = recompute(row({ progress: 10, last_explored_tick: 5, },), true, 6,);
    expect(out,).toEqual({ progress: 10 + (EXPLORE_GAIN - 0.5), fresh: false, },);
  });

  test("scales gain across multiple elapsed ticks", () => {
    const out = recompute(row({ progress: 10, last_explored_tick: 0, },), true, 10,);
    expect(out.progress,).toBeCloseTo(10 + (EXPLORE_GAIN - 0.5) * 10, 10,);
    expect(out.fresh,).toBe(false,);
  });

  test("decays when the location is not being explored", () => {
    const out = recompute(row({ progress: 1, last_explored_tick: 0, },), false, 2,);
    expect(out.progress,).toBeCloseTo(0, 10,);
    expect(out.fresh,).toBe(false,);
  });

  test("clamps progress between 0 and the discovery threshold", () => {
    const floor = recompute(row({ progress: 0.2, last_explored_tick: 0, },), false, 5,);
    expect(floor.progress,).toBe(0,);

    const ceiling = recompute(row({ progress: 99, last_explored_tick: 0, },), true, 5,);
    expect(ceiling.progress,).toBe(DISCOVERY_THRESHOLD,);
  });

  test("marks the threshold crossing fresh once", () => {
    const crossing = recompute(row({ progress: 98, last_explored_tick: 0, },), true, 1,);
    expect(crossing.progress,).toBe(DISCOVERY_THRESHOLD,);
    expect(crossing.fresh,).toBe(true,);

    const already = recompute(row({ progress: 98, last_explored_tick: 0, discovered: 1, },), true, 1,);
    expect(already.fresh,).toBe(false,);
  });

  test("treats a non-advancing tick as one elapsed tick", () => {
    const replay = recompute(row({ progress: 10, last_explored_tick: 5, },), true, 5,);
    expect(replay.progress,).toBeCloseTo(10 + (EXPLORE_GAIN - 0.5), 10,);
  });
});
