// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { LimitHitSink, } from "../../integrations/harness/limit-hit-event";
import { harnessContext, } from "./harness-context";
import { RerouteBudget, } from "./reroute-budget";

describe("harnessContext — optional reroute budget", () => {
  test("old caller shapes keep the exact original context", () => {
    expect(harnessContext({
      taskType: "interactive-turn",
      task: "generate-route",
      turnId: "turn-1",
    },),).toEqual({
      taskType: "interactive-turn",
      task: "generate-route",
      turnId: "turn-1",
    },);
  });

  test("carries the budget alongside the default-off limit-hit sink", () => {
    const budget = new RerouteBudget({ maxAttempts: 3, },);
    const sink: LimitHitSink = () => undefined;
    const ctx = harnessContext({
      taskType: "interactive-turn",
      task: "generate-route",
      limitHitSink: sink,
      rerouteBudget: budget,
    },);

    expect(ctx.rerouteBudget,).toBe(budget,);
    expect(ctx.limitHitSink,).toBe(sink,);
  });
});
