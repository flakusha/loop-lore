// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  composeMetric,
  isCapability,
  parseMetric,
  storedMetricNames,
} from "./ranking-metric";

describe("isCapability", () => {
  test("accepts known capabilities, case-sensitively", () => {
    expect(isCapability("chat",),).toBe(true,);
    expect(isCapability("tool-use",),).toBe(true,);
    expect(isCapability("Chat",),).toBe(false,);
    expect(isCapability("bogus",),).toBe(false,);
    expect(isCapability("",),).toBe(false,);
  });
});

describe("composeMetric", () => {
  test("joins capability and metric with a slash", () => {
    expect(composeMetric("coding", "pass_at_1",),).toBe("coding/pass_at_1",);
    expect(composeMetric("general", "accuracy",),).toBe("general/accuracy",);
  });
});

describe("parseMetric", () => {
  test("canonical names keep their capability prefix", () => {
    expect(parseMetric("coding/pass_at_1",),).toEqual({
      capability: "coding",
      metric: "pass_at_1",
      canonical: "coding/pass_at_1",
    },);
  });

  test("surrounding whitespace is trimmed", () => {
    expect(parseMetric("  vision/ocr  ",),).toEqual({
      capability: "vision",
      metric: "ocr",
      canonical: "vision/ocr",
    },);
  });

  test("legacy bare names resolve through the alias table", () => {
    expect(parseMetric("quality_score",),).toEqual({
      capability: "general",
      metric: "quality_score",
      canonical: "general/quality_score",
    },);

    // `pass_at_1` is also a canonical suffix, but without a prefix the
    // alias table is what places it under `coding`.
    expect(parseMetric("pass_at_1",)?.capability,).toBe("coding",);
    expect(parseMetric("tps",)?.canonical,).toBe("hardware-fit/tps",);
  });

  test("unknown values stay under general with the raw value intact", () => {
    expect(parseMetric("brand_new_metric",),).toEqual({
      capability: "general",
      metric: "brand_new_metric",
      canonical: "general/brand_new_metric",
    },);
  });

  test("an unknown capability prefix does not masquerade as canonical", () => {
    expect(parseMetric("bogus/metric",),).toEqual({
      capability: "general",
      metric: "bogus/metric",
      canonical: "general/bogus/metric",
    },);

    // A leading slash has no capability prefix to claim.
    expect(parseMetric("/orphan",)?.capability,).toBe("general",);
  });
});

describe("storedMetricNames", () => {
  test("canonical input also yields its legacy alias", () => {
    expect(storedMetricNames("general/quality_score",),).toEqual([
      "general/quality_score",
      "quality_score",
    ],);

    expect(storedMetricNames("chat/arena_score",),).toEqual(["chat/arena_score", "arena_score",],);
  });

  test("legacy input yields itself plus the canonical name", () => {
    expect(storedMetricNames("quality_score",),).toEqual(["quality_score", "general/quality_score",],);
  });

  test("blank input yields no stored names", () => {
    expect(storedMetricNames("",),).toEqual([],);
    expect(storedMetricNames("   ",),).toEqual([],);
  });
});
