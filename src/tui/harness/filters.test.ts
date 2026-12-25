// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";

import { formatFilterPairs, parseQueueFilters, parseRunFilters, } from "./filters";

describe("filters", () => {
  test("parses known run-filter keys", () => {
    expect(parseRunFilters("model=m1 profile=p taskType=chat result=ok turnId=t1",),).toEqual({
      model: "m1",
      profile: "p",
      taskType: "chat",
      result: "ok",
      turnId: "t1",
    },);
  });

  test("rejects an unknown run-filter key", () => {
    expect(() => parseRunFilters("bogus=1",)).toThrow("unknown run filter",);
  });

  test("rejects a token without a separator", () => {
    expect(() => parseRunFilters("model",)).toThrow("expected key=value",);
  });

  test("formats only defined, non-empty pairs", () => {
    expect(formatFilterPairs({ model: "m", profile: undefined, result: "", limit: 5, },),).toBe("model=m limit=5",);
  });

  test("parses queue filters including a numeric limit", () => {
    expect(parseQueueFilters("status=queued batchId=b1 limit=5",),).toEqual({
      status: "queued",
      batchId: "b1",
      limit: 5,
    },);
  });

  test("rejects a non-positive queue limit", () => {
    expect(() => parseQueueFilters("limit=0",)).toThrow("limit must be a positive integer",);
  });

  test("rejects an unknown queue-filter key", () => {
    expect(() => parseQueueFilters("model=m",)).toThrow("unknown queue filter",);
  });
});
