// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Contract test for 029_grading_characteristics. Kept outside the migrations
 * directory so migration discovery cannot import it as a migration.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";

import { createSqliteDialect, } from "./index";
import { down, up, } from "./migrations/029_grading_characteristics";

interface ColumnInfo {
  name: string;
  type: string;
}

const RUN_COLUMNS = [
  "id",
  "kind",
  "status",
  "rubric_version",
  "filter_json",
  "source_cursor_from",
  "source_cursor_to",
  "idempotency_key",
  "started_at",
  "finished_at",
  "stats_json",
  "created_at",
  "created_by",
];

const CHARACTERISTIC_COLUMNS = [
  "id",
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

const INSERT_RUN = `INSERT INTO grading_runs
  (id, kind, status, rubric_version, idempotency_key, started_at)
  VALUES (?, 'shadow', 'completed', 'v1', ?, '2026-12-05T00:00:00Z')`;

const INSERT_CHARACTERISTIC = `INSERT INTO model_characteristics
  (id, provider, model, profile, tier, task_type, surface, context_band, verdict,
   window_start, window_end, rubric_version)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/**
 * @param sqlite
 * @param table
 */
function columns(sqlite: Database, table: string,): ColumnInfo[] {
  return sqlite.query(`PRAGMA table_info('${table}')`,).all() as ColumnInfo[];
}

/**
 * @param sqlite
 * @param table
 */
function indexNames(sqlite: Database, table: string,): string[] {
  return (sqlite.query(
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? ORDER BY name`,
  ).all(table,) as { name: string }[]).map((row,) => row.name);
}

describe("029_grading_characteristics", () => {
  let raw: Database;
  let db: Kysely<unknown>;

  beforeEach(() => {
    raw = new Database(":memory:",);
    db = new Kysely<unknown>({ dialect: createSqliteDialect(raw,), },);
  },);

  afterEach(async () => {
    await db.destroy();
    raw.close();
  },);

  test("up creates both tables with the exact column contract", async () => {
    await up(db,);
    expect(columns(raw, "grading_runs",).map((c,) => c.name),).toEqual(RUN_COLUMNS,);
    expect(columns(raw, "model_characteristics",).map((c,) => c.name),)
      .toEqual(CHARACTERISTIC_COLUMNS,);

    const metrics = [
      "confidence",
      "sample_count",
      "quality_score",
      "error_rate",
      "latency_p50_ms",
      "latency_p95_ms",
      "cost_per_1k_observed",
    ];

    for (const column of columns(raw, "model_characteristics",)) {
      if (metrics.includes(column.name,)) {
        expect(column.type.toLowerCase(), `${column.name} type`,).toMatch(/real|integer/,);
      }
    }
  });

  test("unique keys and lookup indexes are present and enforced", async () => {
    await up(db,);
    expect(indexNames(raw, "grading_runs",),)
      .toContain("idx_grading_runs_idempotency_key",);

    expect(indexNames(raw, "model_characteristics",),).toEqual(expect.arrayContaining([
      "idx_model_characteristics_window",
      "idx_model_characteristics_last_graded_at",
      "idx_model_characteristics_provider_model",
    ],),);

    const keyColumns = (raw.query(
      `PRAGMA index_info('idx_model_characteristics_window')`,
    ).all() as { name: string }[]).map((row,) => row.name);

    expect(keyColumns,).toEqual([
      "provider",
      "model",
      "profile",
      "tier",
      "task_type",
      "surface",
      "context_band",
      "rubric_version",
      "window_start",
      "window_end",
    ],);

    raw.query(INSERT_RUN,).run("run-1", "key-1",);
    expect(() => raw.query(INSERT_RUN,).run("run-2", "key-1",))
      .toThrow(/UNIQUE constraint failed/,);

    const key = ["m-1", "openai", "gpt", "default", "free", "chat", "web", "short", "pass", "w0", "w1", "v1",];
    raw.query(INSERT_CHARACTERISTIC,).run(...key,);
    const duplicate = [...key,];
    duplicate[0] = "m-2";
    expect(() => raw.query(INSERT_CHARACTERISTIC,).run(...duplicate,))
      .toThrow(/UNIQUE constraint failed/,);

    const run = raw.query(
      "SELECT id, kind, status, rubric_version, idempotency_key, started_at FROM grading_runs WHERE id = 'run-1'",
    ).get() as Record<string, unknown>;

    expect(run.id,).toBe("run-1",);
    expect(run.kind,).toBe("shadow",);
    expect(run.status,).toBe("completed",);
    expect(run.rubric_version,).toBe("v1",);
    expect(run.idempotency_key,).toBe("key-1",);
    expect(run.started_at,).toBe("2026-12-05T00:00:00Z",);

    const characteristic = raw.query(
      `SELECT id, provider, model, profile, tier, task_type, surface, context_band, verdict,
              window_start, window_end, rubric_version FROM model_characteristics WHERE id = 'm-1'`,
    ).get() as Record<string, unknown>;

    expect(characteristic.id,).toBe("m-1",);
    expect(characteristic.provider,).toBe("openai",);
    expect(characteristic.model,).toBe("gpt",);
    expect(characteristic.profile,).toBe("default",);
    expect(characteristic.tier,).toBe("free",);
    expect(characteristic.task_type,).toBe("chat",);
    expect(characteristic.surface,).toBe("web",);
    expect(characteristic.context_band,).toBe("short",);
    expect(characteristic.verdict,).toBe("pass",);
    expect(characteristic.window_start,).toBe("w0",);
    expect(characteristic.window_end,).toBe("w1",);
    expect(characteristic.rubric_version,).toBe("v1",);
  });

  test("unobserved metrics stay NULL and down/up round-trips", async () => {
    await up(db,);
    raw.query(INSERT_CHARACTERISTIC,).run(
      "m-1",
      "openai",
      "gpt",
      "default",
      "free",
      "chat",
      "web",
      "short",
      "pass",
      "w0",
      "w1",
      "v1",
    );

    const row = raw.query(
      `SELECT confidence, quality_score, error_rate, latency_p50_ms, cost_per_1k_observed,
              evidence_refs_json, last_graded_at FROM model_characteristics WHERE id = 'm-1'`,
    ).get() as Record<string, unknown>;

    for (const value of Object.values(row,)) {
      expect(value,).toBeNull();
    }

    await down(db,);
    expect(indexNames(raw, "grading_runs",),).toEqual([],);
    expect(indexNames(raw, "model_characteristics",),).toEqual([],);

    await up(db,);
    expect(raw.query("SELECT count(*) AS n FROM model_characteristics",).get(),)
      .toEqual({ n: 0, },);
  });
});
