// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loader bounds and holder round-trip. The DB is a recording stub: no SQLite,
 * no shared state, and flag-off is proven by a stub that throws on execute.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { toDate, } from "../utils/date";
import {
  getRoutingCatalog,
  loadCharacteristicsCatalog,
  setRoutingCatalog,
} from "./grading-characteristics-catalog";
import type { GradingCharacteristicRow, } from "./grading-shadow";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0,);
const DAY = 24 * 60 * 60 * 1000;
const AGGREGATE_COLUMNS = [
  "provider",
  "model",
  "profile",
  "tier",
  "task_type",
  "surface",
  "context_band",
  "verdict",
  "confidence",
  "sample_count",
  "use_scenario_tags_json",
  "pitfall_tags_json",
  "evidence_refs_json",
  "quality_score",
  "error_rate",
  "latency_p50_ms",
  "latency_p95_ms",
  "cost_per_1k_observed",
  "window_start",
  "window_end",
  "last_graded_at",
  "rubric_version",
  "source",
];

interface RecordedQuery {
  table: string;
  columns: readonly string[];
  where: unknown[][];
  orderBy: unknown[][];
  limit: number | undefined;
  executions: number;
}

/**
 * Chainable stand-in for the Kysely select builder. Every call is recorded so
 * the test can assert the exact aggregate projection without a real database.
 */
function stubDb(
  result: readonly Record<string, unknown>[],
  throwOnExecute = false,
): { db: Kysely<DB>; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const db = {
    selectFrom(table: string,) {
      const query: RecordedQuery = {
        table,
        columns: [],
        where: [],
        orderBy: [],
        limit: undefined,
        executions: 0,
      };

      queries.push(query,);
      const builder = {
        select(columns: readonly string[],) {
          query.columns = columns;
          return builder;
        },
        where(...args: unknown[]) {
          query.where.push(args,);
          return builder;
        },
        orderBy(...args: unknown[]) {
          query.orderBy.push(args,);
          return builder;
        },
        limit(value: number,) {
          query.limit = value;
          return builder;
        },
        async execute() {
          query.executions += 1;
          if (throwOnExecute) { throw new Error("unexpected DB read",); }
          return result;
        },
      };

      return builder;
    },
  };

  return { db: db as unknown as Kysely<DB>, queries, };
}

/** One DB-shaped aggregate row; overrides exercise null/non-finite handling. */
function rawRow(overrides: Record<string, unknown> = {},) {
  return {
    provider: "provider-a",
    model: "model-a",
    profile: "",
    tier: "",
    task_type: "",
    surface: "",
    context_band: "",
    verdict: "good",
    confidence: 0.9,
    sample_count: 12,
    use_scenario_tags_json: "[]",
    pitfall_tags_json: "[]",
    evidence_refs_json: "[]",
    quality_score: 0.95,
    error_rate: 0,
    latency_p50_ms: 100,
    latency_p95_ms: 200,
    cost_per_1k_observed: 0.001,
    window_start: toDate(NOW - DAY,).toISOString(),
    window_end: toDate(NOW - 1000,).toISOString(),
    last_graded_at: toDate(NOW - 500,).toISOString(),
    rubric_version: "v1",
    source: "shadow",
    ...overrides,
  };
}

const CATALOG_ROW: GradingCharacteristicRow = {
  ...rawRow(),
  confidence: 0.9,
  sample_count: 12,
  error_rate: 0,
};

afterEach(() => {
  setRoutingCatalog([],);
},);

describe("loadCharacteristicsCatalog", () => {
  test("flag off means no DB query at all", async () => {
    const { db, queries, } = stubDb([], true,);

    expect(await loadCharacteristicsCatalog(db,),).toEqual([],);
    expect(await loadCharacteristicsCatalog(db, { enabled: false, },),).toEqual([],);
    expect(queries,).toEqual([],);
  });

  test("clamps an oversized window to 7d and an oversized limit to 100", async () => {
    const { db, queries, } = stubDb([],);

    await loadCharacteristicsCatalog(db, {
      enabled: true,
      now: NOW,
      windowMs: 30 * DAY,
      limit: 500,
    },);

    expect(queries[0]?.table,).toBe("model_characteristics",);
    expect(queries[0]?.where,).toEqual([
      ["window_end", ">=", toDate(NOW - 7 * DAY,).toISOString(),],
    ],);

    expect(queries[0]?.orderBy,).toEqual([["window_end", "desc",],],);
    expect(queries[0]?.limit,).toBe(100,);
  });

  test("defaults to a 24h window and 50 rows", async () => {
    const { db, queries, } = stubDb([],);

    await loadCharacteristicsCatalog(db, { enabled: true, now: NOW, },);

    expect(queries[0]?.where,).toEqual([
      ["window_end", ">=", toDate(NOW - DAY,).toISOString(),],
    ],);

    expect(queries[0]?.limit,).toBe(50,);
  });

  test("selects aggregate columns only, with no id or content", async () => {
    const { db, queries, } = stubDb([],);

    await loadCharacteristicsCatalog(db, { enabled: true, now: NOW, },);

    expect(queries[0]?.columns,).toEqual(AGGREGATE_COLUMNS,);
  });

  test("preserves unknown and non-finite metrics as null", async () => {
    const { db, } = stubDb([
      rawRow({
        confidence: null,
        sample_count: null,
        quality_score: Number.NaN,
        latency_p50_ms: null,
        cost_per_1k_observed: Number.POSITIVE_INFINITY,
        last_graded_at: null,
        source: null,
        use_scenario_tags_json: null,
      },),
    ],);

    const rows = await loadCharacteristicsCatalog(db, { enabled: true, now: NOW, },);
    expect(rows,).toHaveLength(1,);
    const row = rows[0]!;
    expect(row.confidence,).toBeNaN();
    expect(row.sample_count,).toBeNaN();
    expect(row.quality_score,).toBeNull();
    expect(row.latency_p50_ms,).toBeNull();
    expect(row.cost_per_1k_observed,).toBeNull();
    expect(row.last_graded_at,).toBe("",);
    expect(row.source,).toBe("",);
    expect(row.use_scenario_tags_json,).toBe("",);
    expect(row.provider,).toBe("provider-a",);
    expect(row.window_end,).toBe(toDate(NOW - 1000,).toISOString(),);
    expect(Object.keys(row,),).not.toContain("id",);
  });
});

describe("routing catalog holder", () => {
  test("round-trips the boot-time rows", () => {
    expect(getRoutingCatalog(),).toEqual([],);
    setRoutingCatalog([CATALOG_ROW,],);
    expect(getRoutingCatalog(),).toEqual([CATALOG_ROW,],);
  });
});
