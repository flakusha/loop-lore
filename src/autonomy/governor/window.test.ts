// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { BudgetRow, GovernorLimit, } from "./types";
import { effectiveWindow, } from "./window";

const LIMIT: GovernorLimit = { windowMs: 60_000, cap: 3, };
const NOW = 1_000_000;

function row(startMs: number, count: number,): BudgetRow {
  return {
    scope_kind: "actor",
    scope_id: "a1",
    limit_name: "per_tick_action",
    window_start_at: new Date(startMs,).toISOString(),
    window_count: count,
    updated_at: new Date(startMs,).toISOString(),
  };
}

describe("effectiveWindow", () => {
  test("null row reads as a fresh window opening at nowMs", () => {
    expect(effectiveWindow(null, LIMIT, NOW,),).toEqual({
      startMs: NOW,
      count: 0,
      resetAtMs: NOW + 60_000,
    },);
  });

  test("row whose window has fully rolled past reads as fresh", () => {
    const stale = row(NOW - 60_000, 5,);
    expect(effectiveWindow(stale, LIMIT, NOW,),).toEqual({
      startMs: NOW,
      count: 0,
      resetAtMs: NOW + 60_000,
    },);
  });

  test("row exactly at the window boundary is rolled past (>=)", () => {
    const w = effectiveWindow(row(NOW - 60_000, 2,), LIMIT, NOW,);
    expect(w.startMs,).toBe(NOW,);
    expect(w.count,).toBe(0,);
  });

  test("row 1ms before the boundary is still live and returned unchanged", () => {
    const startMs = NOW - 59_999;
    const live = row(startMs, 2,);
    expect(effectiveWindow(live, LIMIT, NOW,),).toEqual({
      startMs,
      count: 2,
      resetAtMs: startMs + 60_000,
    },);
  });

  test("live row resetAtMs derives from the row's own start, not nowMs", () => {
    const startMs = NOW - 30_000;
    const w = effectiveWindow(row(startMs, 1,), LIMIT, NOW,);
    expect(w.resetAtMs,).toBe(startMs + 60_000,);
    expect(w.resetAtMs,).not.toBe(NOW + 60_000,);
  });
});
