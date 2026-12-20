// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Slice 6 urgency weights: the existing ModelRouter strategies apply by
 * TaskSignal when no rule/strategy is configured.
 */
import { describe, expect, test, } from "bun:test";
import { ModelRouter, type RoutableModel, } from "./router";
import { AUTO_GEN, INTERACTIVE_TURN, } from "./task-signal";

function candidate(partial: Partial<RoutableModel> & { name: string },): RoutableModel {
  return { model: partial.name, capabilities: {}, ...partial, };
}

describe("urgency weights by TaskSignal", () => {
  test("interactive signal orders fastest known-latency candidate first", () => {
    const router = new ModelRouter();
    const result = router.route(INTERACTIVE_TURN, [
      candidate({ name: "slow", avgLatencyMs: 900, },),
      candidate({ name: "fast", avgLatencyMs: 50, },),
      candidate({ name: "mid", avgLatencyMs: 300, },),
    ],);

    expect(result.primary?.name,).toBe("fast",);
    expect(result.fallbacks.map((f,) => f.name),).toEqual(["mid", "slow",],);
  });

  test("auto-gen signal orders cheapest admitted candidate first", () => {
    const router = new ModelRouter();
    const result = router.route(AUTO_GEN, [
      candidate({ name: "pricey", costPer1kTokens: 3, },),
      candidate({ name: "cheap", costPer1kTokens: 0.1, },),
      candidate({ name: "mid", costPer1kTokens: 1, },),
    ],);

    expect(result.primary?.name,).toBe("cheap",);
    expect(result.fallbacks.map((f,) => f.name),).toEqual(["mid", "pricey",],);
  });

  test("unknown price and latency sort last but never exclude", () => {
    const router = new ModelRouter();
    const interactive = router.route(INTERACTIVE_TURN, [
      candidate({ name: "unknown-latency", },),
      candidate({ name: "known", avgLatencyMs: 800, },),
    ],);

    expect(interactive.primary?.name,).toBe("known",);
    expect(interactive.fallbacks.map((f,) => f.name),).toEqual(["unknown-latency",],);

    const autoGen = router.route(AUTO_GEN, [
      candidate({ name: "unknown-price", },),
      candidate({ name: "known", costPer1kTokens: 9, },),
    ],);

    expect(autoGen.primary?.name,).toBe("known",);
    expect(autoGen.fallbacks.map((f,) => f.name),).toEqual(["unknown-price",],);
  });
});
