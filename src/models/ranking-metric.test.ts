// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { composeMetric, METRICS, parseMetric, storedMetricNames, } from "./ranking-metric";

/** Legacy metric name → canonical capability/metric. */
const LEGACY: readonly (readonly [string, string,])[] = [
  ["quality_score", "general/quality_score",],
  ["arena_score", "chat/arena_score",],
  ["pass_at_1", "coding/pass_at_1",],
  ["accuracy", "general/accuracy",],
  ["reaction_rate", "chat/reaction_rate",],
  ["completion_rate", "assistant/completion_rate",],
  ["tool_success_rate", "tool-use/tool_success_rate",],
  ["fit_score", "hardware-fit/fit_score",],
  ["tps", "hardware-fit/tps",],
];

describe("parseMetric", () => {
  it("maps every legacy metric to its capability", () => {
    for (const [legacy, canonical,] of LEGACY) {
      const parsed = parseMetric(legacy,);
      expect(parsed.canonical,).toBe(canonical,);
      expect(parsed.capability as string,).toBe(canonical.split("/",)[0] ?? "",);
      expect(METRICS[canonical],).toBeDefined();
    }
  });

  it("keeps a canonical capability/metric name", () => {
    expect(parseMetric("coding/pass_at_1",),).toEqual({
      capability: "coding",
      metric: "pass_at_1",
      canonical: "coding/pass_at_1",
    },);

    expect(parseMetric("coding/bleu",),).toEqual({ capability: "coding", metric: "bleu", canonical: "coding/bleu", },);
  });

  it("falls back to general for unknown and empty metrics", () => {
    expect(parseMetric("mystery_metric",),).toEqual({
      capability: "general",
      metric: "mystery_metric",
      canonical: "general/mystery_metric",
    },);

    expect(parseMetric("",).capability,).toBe("general",);
  });

  it("round-trips aliases through composeMetric", () => {
    for (const [legacy, canonical,] of LEGACY) {
      const parsed = parseMetric(legacy,);
      expect(composeMetric(parsed.capability, parsed.metric,),).toBe(canonical,);
    }
  });
});

describe("storedMetricNames", () => {
  it("returns canonical and legacy names for one metric", () => {
    expect(storedMetricNames("quality_score",),).toContain("general/quality_score",);
    expect(storedMetricNames("general/quality_score",),).toContain("quality_score",);
    expect(storedMetricNames("chat/arena_score",),).toContain("arena_score",);
  });

  it("keeps unknown names queryable and drops empty", () => {
    expect(storedMetricNames("mystery_metric",),).toEqual(["mystery_metric", "general/mystery_metric",],);
    expect(storedMetricNames("",),).toEqual([],);
  });
});
