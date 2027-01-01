// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { beforeEach, describe, expect, test, } from "bun:test";
import {
  clearRoutingDecisions,
  getRoutingDecisions,
  recordRoutingDecision,
  ROUTING_DECISION_RECORD_LIMIT,
  routingDecisionObservabilityEnabled,
  type RoutingDecisionRecord,
  routingPolicySource,
} from "./decision-record";
import type { GenerationRoutingConfig, } from "./routing-config";

/**
 * @param overrides - record fields to replace
 * @returns one minimal metadata-only decision record
 */
function record(overrides: Partial<RoutingDecisionRecord> = {},): RoutingDecisionRecord {
  return {
    source: "generation-failover",
    candidates: [],
    skips: [],
    outcome: "selected",
    at: "2026-12-05T00:00:00.000Z",
    ...overrides,
  };
}

describe("routing decision observability", () => {
  beforeEach(() => {
    clearRoutingDecisions();
  },);

  test("stays off unless explicitly enabled", () => {
    expect(routingDecisionObservabilityEnabled({},),).toBe(false,);
    expect(routingDecisionObservabilityEnabled({ LOOP_LORE_ROUTING_DECISION_OBSERVABILITY: "0", },),).toBe(false,);
    expect(routingDecisionObservabilityEnabled({ LOOP_LORE_ROUTING_DECISION_OBSERVABILITY: "1", },),).toBe(true,);
  });

  test("recording is a no-op while disabled", () => {
    recordRoutingDecision(record(), {},);
    expect(getRoutingDecisions(),).toEqual([],);
  });

  test("the ring keeps the newest records within the limit", () => {
    const env = { LOOP_LORE_ROUTING_DECISION_OBSERVABILITY: "1", };
    for (let i = 0; i < ROUTING_DECISION_RECORD_LIMIT + 5; i++) {
      recordRoutingDecision(record({ winner: `m-${i}`, },), env,);
    }

    const kept = getRoutingDecisions();
    expect(kept.length,).toBe(ROUTING_DECISION_RECORD_LIMIT,);
    expect(kept[0]?.winner,).toBe("m-5",);
    expect(kept.at(-1,)?.winner,).toBe(`m-${ROUTING_DECISION_RECORD_LIMIT + 4}`,);
  });

  test("policy source prefers task rules over strategy over default", () => {
    const config: GenerationRoutingConfig = {
      strategy: "cheapest",
      rules: [{ taskType: "auto-gen", strategy: "fastest", },],
    };

    expect(routingPolicySource(config, { taskType: "auto-gen", },),).toBe("task-rule",);
    expect(routingPolicySource(config, { taskType: "harness", },),).toBe("strategy",);
    expect(routingPolicySource({} as GenerationRoutingConfig, { taskType: "harness", },),).toBe("default",);
    expect(routingPolicySource(undefined, { taskType: "harness", },),).toBe("none",);
    expect(routingPolicySource(config, undefined,),).toBe("none",);
  });
});
