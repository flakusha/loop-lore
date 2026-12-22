// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  authorityTier,
  compareRankingRows,
  DEFAULT_ROUTING_WINDOW_MS,
  isRowAdmissible,
  isRowExpired,
  isRowOutsideRoutingWindow,
  type RankingRowLike,
  resolveRanking,
  rowSampleCount,
} from "./ranking-resolver";

const NOW = Date.parse("2026-12-21T00:00:00.000Z",);

function row(over: Partial<RankingRowLike> = {},): RankingRowLike {
  return {
    subject_key: "hf:org/model-a",
    metric: "quality_score",
    value: 0.5,
    source: "livebench",
    basis: "imported",
    observed_at: "2026-11-01T00:00:00.000Z",
    expires_at: null,
    meta: "{}",
    ...over,
  };
}

const resolve = (rows: RankingRowLike[], candidates: readonly string[] = ["org/model-a",],) =>
  resolveRanking(candidates, rows, {
    preferences: ["general/quality_score",],
    now: NOW,
    overrides: {
      version: 1,
      disabledSources: [],
      disabledMetrics: [],
      pins: [],
      excludes: [],
      bans: [],
    },
  },);

describe("ranking resolver authority matrix", () => {
  test("authority classes order local-measured > benchmark > community > formula", () => {
    expect(authorityTier("local-measured",),).toBeLessThan(authorityTier("benchmark",),);
    expect(authorityTier("benchmark",),).toBe(authorityTier("official",),);
    expect(authorityTier("benchmark",),).toBeLessThan(authorityTier("community",),);
    expect(authorityTier("community",),).toBeLessThan(authorityTier("formula",),);
  });

  test("a lower-authority row never outranks a higher-authority one", () => {
    const best = resolve([
      row({ source: "lmarena", value: 0.99, metric: "arena_score", },),
      row({ source: "livebench", value: 0.4, },),
    ],);

    expect(best?.row.source,).toBe("livebench",);
    expect(best?.row.value,).toBe(0.4,);
  });

  test("within one class the higher value wins", () => {
    const best = resolve([
      row({ subject_key: "hf:org/model-a", value: 0.4, },),
      row({ subject_key: "hf:org/model-b", value: 0.8, },),
    ], ["org/model-a", "org/model-b",],);

    expect(best?.candidate,).toBe("org/model-b",);
  });

  test("no admissible row is null, never a zero score", () => {
    expect(resolve([],),).toBeNull();
    expect(resolve([row({ value: Number.NaN, },),],),).toBeNull();
  });
});

describe("ranking resolver expiry and kill switches", () => {
  test("expired rows are skipped", () => {
    expect(isRowExpired(row({ expires_at: "2026-12-20T00:00:00.000Z", },), NOW,),).toBe(true,);
    expect(isRowExpired(row({ expires_at: null, },), NOW,),).toBe(false,);
    expect(resolve([row({ expires_at: "2026-12-20T00:00:00.000Z", value: 0.99, },),],),).toBeNull();
  });

  test("disabled sources and metrics drop rows", () => {
    const overrides = {
      version: 1 as const,
      disabledSources: ["livebench",],
      disabledMetrics: [],
      pins: [],
      excludes: [],
      bans: [],
    };

    expect(isRowAdmissible(row(), { now: NOW, overrides, },),).toBe(false,);
    expect(
      resolveRanking(["org/model-a",], [row(),], { preferences: ["general/quality_score",], now: NOW, overrides, },),
    )
      .toBeNull();
  });
});

describe("ranking resolver routing window", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const at = (days: number,) => new Date(NOW - days * DAY,).toISOString();

  test("measured rows decay at the read boundary without deleting history", () => {
    const fresh = row({ basis: "measured", observed_at: at(29,), },);
    const stale = row({ basis: "measured", observed_at: at(31,), },);
    expect(isRowOutsideRoutingWindow(fresh, NOW,),).toBe(false,);
    expect(isRowOutsideRoutingWindow(stale, NOW,),).toBe(true,);
    expect(resolveRanking(["org/model-a",], [stale,], { preferences: ["general/quality_score",], now: NOW, },),)
      .toBeNull();

    expect(resolveRanking(["org/model-a",], [fresh,], { preferences: ["general/quality_score",], now: NOW, },),)
      .not.toBeNull();
  });

  test("imported rows keep their own expiry instead of the measured window", () => {
    expect(isRowOutsideRoutingWindow(row({ basis: "imported", observed_at: at(365,), },), NOW,),).toBe(false,);
  });

  test("the window is configurable per call", () => {
    const weekOld = row({ basis: "measured", observed_at: at(7,), },);
    expect(isRowOutsideRoutingWindow(weekOld, NOW, 5 * DAY,),).toBe(true,);
    expect(isRowOutsideRoutingWindow(weekOld, NOW, 8 * DAY,),).toBe(false,);
    expect(DEFAULT_ROUTING_WINDOW_MS,).toBe(30 * DAY,);
  });
});

describe("ranking resolver tie-break determinism", () => {
  test("higher value, then newer observation, then samples, then source name", () => {
    const older = row({ value: 0.7, observed_at: "2026-11-01T00:00:00.000Z", },);
    const newer = row({ value: 0.7, observed_at: "2026-12-01T00:00:00.000Z", },);
    expect(compareRankingRows(older, newer,),).toBeGreaterThan(0,);

    const moreSamples = row({
      value: 0.7,
      observed_at: "2026-12-01T00:00:00.000Z",
      meta: JSON.stringify({ messages: 9, },),
    },);

    expect(compareRankingRows(newer, moreSamples,),).toBeGreaterThan(0,);

    const alpha = row({ value: 0.7, observed_at: "2026-12-01T00:00:00.000Z", source: "alpha", },);
    const zeta = row({ value: 0.7, observed_at: "2026-12-01T00:00:00.000Z", source: "zeta", },);
    expect(compareRankingRows(alpha, zeta,),).toBeLessThan(0,);
  });

  test("sample count is read from meta without NaN", () => {
    expect(rowSampleCount("{}",),).toBe(0,);
    expect(rowSampleCount(JSON.stringify({ sample_count: 4, },),),).toBe(4,);
  });

  test("resolving the same rows twice gives the same order", () => {
    const rows = [
      row({ subject_key: "hf:org/a", value: 0.5, source: "livebench", },),
      row({ subject_key: "hf:org/b", value: 0.5, source: "livebench", },),
    ];

    const candidates = ["org/b", "org/a",];
    expect(resolveRanking(candidates, rows, { preferences: ["general/quality_score",], now: NOW, },),)
      .toEqual(resolveRanking(candidates, rows, { preferences: ["general/quality_score",], now: NOW, },),);
  });
});

describe("ranking resolver identity parity", () => {
  test("provider|model, hf:org/name and llmfit keys match their candidate ids", () => {
    const cases: [string, string,][] = [
      ["local-a|qwen3-8b", "qwen3-8b",],
      ["hf:meta/GLM-5", "zai/glm-5",],
      ["llmfit:qwen3-8b|ctx4096", "qwen3-8b",],
    ];

    for (const [subject, candidate,] of cases) {
      expect(resolve([row({ subject_key: subject, },),], [candidate,],)?.candidate,).toBe(candidate,);
    }
  });

  test("empty subjects never match", () => {
    expect(resolve([row({ subject_key: "", },),], ["",],),).toBeNull();
  });
});

describe("ranking resolver inseparability hook", () => {
  test("an inseparable improvement keeps the incumbent candidate", () => {
    const out = resolveRanking(["org/a", "org/b",], [
      row({ subject_key: "hf:org/a", value: 0.5, meta: JSON.stringify({ std_error: 0.3, },), },),
      row({ subject_key: "hf:org/b", value: 0.55, meta: JSON.stringify({ std_error: 0.3, },), },),
    ], {
      preferences: ["general/quality_score",],
      now: NOW,
      signalOf: () => ({ score: 0.5, stdError: 0.3, }),
      inseparable: () => true,
    },);

    expect(out?.candidate,).toBe("org/a",);
  });
});
