// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { beforeEach, describe, expect, test, } from "bun:test";
import {
  getHarnessSkipReasonCounts,
  HARNESS_SKIP_REASONS,
  recordHarnessSkipReason,
  resetHarnessSkipReasonCounters,
} from "./skip-reason-counters";

describe("harness skip-reason counters", () => {
  beforeEach(() => {
    resetHarnessSkipReasonCounters();
  },);

  test("starts zeroed over the fixed reason set", () => {
    expect(getHarnessSkipReasonCounts(),).toEqual({
      tos_unacknowledged: 0,
      model_not_allowed: 0,
      quota: 0,
      breaker: 0,
      capability: 0,
      health: 0,
    },);

    expect([...HARNESS_SKIP_REASONS,].sort(),).toEqual([
      "breaker",
      "capability",
      "health",
      "model_not_allowed",
      "quota",
      "tos_unacknowledged",
    ],);
  });

  test("increments per reason and resets to zero", () => {
    recordHarnessSkipReason("quota",);
    recordHarnessSkipReason("quota",);
    recordHarnessSkipReason("breaker",);

    const counts = getHarnessSkipReasonCounts();
    expect(counts.quota,).toBe(2,);
    expect(counts.breaker,).toBe(1,);
    expect(counts.health,).toBe(0,);

    resetHarnessSkipReasonCounters();
    expect(getHarnessSkipReasonCounts().quota,).toBe(0,);
  });
});
