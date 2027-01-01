// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The four test chunk gates must all carry the one shared per-test budget.
 */
import { describe, expect, test, } from "bun:test";
import { checks, TEST_CHUNK_GATE_NAMES, } from "./gates.mjs";

describe("test chunk timeout budget", () => {
  test("every chunk command carries the same explicit per-test timeout", () => {
    const budgets = TEST_CHUNK_GATE_NAMES.map((name,) => {
      const match = /--timeout=(\d+)/.exec(checks[name],);
      return match?.[1];
    },);
    expect(budgets,).toHaveLength(4,);
    expect(new Set(budgets,).size,).toBe(1,);
    expect(Number(budgets[0],),).toBeGreaterThan(0,);
  });
});
