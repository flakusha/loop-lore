// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { GenerationStatus, } from "../db/enums";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertMessages,
  insertUsers,
} from "../test-utils/insert-helpers";
import {
  collectGenerationAttempts,
  gradeObservations,
  runGradingShadow,
  runShadowGradingFromAttempts,
  shadowWindow,
} from "./grading-shadow";
import type { GradingObservation, } from "./grading-shadow";

const gradeOptions = {
  windowStart: "2026-12-05T00:00:00.000Z",
  windowEnd: "2026-12-05T02:00:00.000Z",
  rubricVersion: "v1",
  source: "test",
  now: "2026-12-05T03:00:00.000Z",
};

/**
 * @param overrides - observation fields to replace
 * @returns one well-formed aggregate observation
 */
function observation(overrides: Partial<GradingObservation> = {},): GradingObservation {
  return { provider: "provider", model: "model", outcome: "ok", ...overrides, };
}

describe("shadow grading aggregation", () => {
  test("rolls a group into deterministic reported-value statistics", () => {
    const observations = [100, 200, 300, 400, 500,].map((latencyMs, index,) =>
      observation({
        latencyMs,
        inputTokens: 100,
        outputTokens: 100,
        costUsd: index < 2 ? 0.02 : null,
        outcome: index === 4 ? "error" : "ok",
        scenarioTags: index < 3 ? ["roleplay",] : [],
        pitfallTags: index < 2 ? ["loop",] : [],
        evidenceRefs: ["aggregate:batch",],
      },)
    );

    const result = gradeObservations(observations, gradeOptions,);

    expect(result.stats,).toEqual({ observations: 5, skipped: 0, groups: 1, characteristics: 1, },);
    expect(result.rows,).toEqual(gradeObservations(observations, gradeOptions,).rows,);
    const row = result.rows[0]!;
    expect([row.provider, row.model, row.profile, row.tier,],).toEqual(["provider", "model", "", "",],);
    expect([row.task_type, row.surface, row.context_band,],).toEqual(["", "", "",],);
    expect(row.sample_count,).toBe(5,);
    expect(row.verdict,).toBe("caution",);
    expect(row.confidence,).toBe(0.25,);
    expect(row.error_rate,).toBe(0.2,);
    expect(row.quality_score,).toBe(0.8,);
    expect(row.latency_p50_ms,).toBe(300,);
    expect(row.latency_p95_ms,).toBe(500,);
    expect(row.cost_per_1k_observed,).toBe(0.1,);
    expect(JSON.parse(row.use_scenario_tags_json,),).toEqual(["roleplay",],);
    expect(JSON.parse(row.pitfall_tags_json,),).toEqual(["loop",],);
    expect(JSON.parse(row.evidence_refs_json,),).toEqual(["aggregate:batch",],);
    expect(row.last_graded_at,).toBe(gradeOptions.now,);
  });

  test("skips unknown or ambiguous observations instead of fabricating rows", () => {
    const observations = [
      observation({ provider: "", },),
      observation({ model: "x".repeat(129,), },),
      observation({ outcome: "unknown" as GradingObservation["outcome"], },),
      observation({ latencyMs: Number.NaN, },),
      observation({ evidenceRefs: ["bad ref!",], },),
      observation(),
    ];

    const result = gradeObservations(observations, gradeOptions,);
    expect(result.stats.skipped,).toBe(5,);
    expect(result.rows.length,).toBe(1,);
    expect(result.rows[0]!.sample_count,).toBe(1,);
    expect(result.rows[0]!.verdict,).toBe("insufficient",);
    expect(result.rows[0]!.latency_p50_ms,).toBeNull();
    expect(result.rows[0]!.cost_per_1k_observed,).toBeNull();
  });

  test("unreported metrics stay null, never zero", () => {
    const result = gradeObservations([observation(), observation({ outcome: "error", },),], gradeOptions,);
    const row = result.rows[0]!;
    expect(row.error_rate,).toBe(0.5,);
    expect(row.quality_score,).toBe(0.5,);
    expect(row.latency_p50_ms,).toBeNull();
    expect(row.latency_p95_ms,).toBeNull();
    expect(row.cost_per_1k_observed,).toBeNull();
    expect(JSON.parse(row.use_scenario_tags_json,),).toEqual([],);
  });

  test("clamps the collection window into the past day", () => {
    const wide = shadowWindow({ now: "2026-12-05T12:00:00.000Z", windowMs: 999_000_000, },);
    expect(wide,).toEqual({
      from: "2026-12-04T12:00:00.000Z",
      to: "2026-12-05T12:00:00.000Z",
    },);

    expect(shadowWindow({ now: "2026-12-05T12:00:00.000Z", windowMs: 1000, },).from,)
      .toBe("2026-12-05T11:59:00.000Z",);
  });
});

describe("shadow grading persistence", () => {
  test("same idempotency key returns the first run and writes one row set", async () => {
    const fixture = await createTestDb();
    try {
      const options = {
        ...gradeOptions,
        idempotencyKey: "shadow:test:key",
        observations: [observation({ latencyMs: 10, },),],
      };

      const first = await runGradingShadow(fixture.db, options,);
      const second = await runGradingShadow(fixture.db, {
        ...options,
        observations: [observation({ latencyMs: 999, },),],
      },);

      expect(first.created,).toBe(true,);
      expect(second.runId,).toBe(first.runId,);
      expect(second.created,).toBe(false,);
      expect(second.stats,).toEqual(first.stats,);
      expect(first.stats,).toEqual({ observations: 1, skipped: 0, groups: 1, characteristics: 1, },);
      expect(Object.keys(first.stats,).sort(),).toEqual([
        "characteristics",
        "groups",
        "observations",
        "skipped",
      ],);

      const runs = fixture.sqlite.query("SELECT id FROM grading_runs",).all() as { id: string }[];
      const rows = fixture.sqlite.query("SELECT id FROM model_characteristics",).all() as { id: string }[];
      expect(runs.length,).toBe(1,);
      expect(rows.length,).toBe(1,);
      expect(runs[0]!.id,).toBe(first.runId,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("a row set larger than one insert chunk writes every row", async () => {
    const fixture = await createTestDb();
    try {
      // 250 one-row groups: more than the 200-row insert chunk.
      const observations = Array.from(
        { length: 250, },
        (_, index,) => observation({ provider: "provider", model: `model-${index}`, },),
      );

      const run = await runGradingShadow(fixture.db, {
        ...gradeOptions,
        idempotencyKey: "shadow:test:chunks",
        observations,
      },);

      const rows = fixture.sqlite.query(
        "SELECT id FROM model_characteristics ORDER BY id",
      ).all() as { id: string }[];

      expect(rows.length,).toBe(250,);
      expect(new Set(rows.map((row,) => row.id),).size,).toBe(250,);
      expect(run.stats.characteristics,).toBe(250,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});

describe("shadow grading from stored attempts", () => {
  test("grades an empty attempt window idempotently", async () => {
    const fixture = await createTestDb();
    try {
      const now = "2026-12-05T03:00:00.000Z";
      const window = shadowWindow({ now, windowMs: 3 * 3_600_000, },);
      expect(await collectGenerationAttempts(fixture.db, { window, },),).toEqual([],);

      const first = await runShadowGradingFromAttempts(fixture.db, { rubricVersion: "v1", now, },);
      expect(first.created,).toBe(true,);
      expect(first.stats.observations,).toBe(0,);

      const second = await runShadowGradingFromAttempts(fixture.db, { rubricVersion: "v1", now, },);
      expect(second.created,).toBe(false,);
      expect(second.runId,).toBe(first.runId,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("rejects an inverted collection window", async () => {
    const fixture = await createTestDb();
    try {
      await expect(
        collectGenerationAttempts(fixture.db, {
          window: { from: "2026-12-05T03:00:00.000Z", to: "2026-12-05T01:00:00.000Z", },
        },),
      ).rejects.toThrow("Invalid collection window",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("excludes quota-labeled attempts and appends a distinct regrade shadow", async () => {
    const fixture = await createTestDb();
    try {
      const now = "2026-12-05T03:00:00.000Z";
      const createdAt = "2026-12-05 02:00:00";
      const userId = await insertUsers(fixture.db, "shadow-user", "Shadow",);
      const actorId = await insertActors(fixture.db, "npc",);
      const chatId = await insertChats(fixture.db, "shadow-chat", userId,);
      const parentId = await insertMessages(fixture.db, chatId, actorId, "user", "go", {
        status: "confirmed",
        visibility: "visible",
      },);

      for (let i = 0; i < 3; i++) {
        await insertGenerationAttempts(fixture.db, chatId, parentId, actorId, `ok-${i}`, "shadow-model", "local-s", {
          status: GenerationStatus.Completed,
          generation_time_ms: 100,
          created_at: createdAt,
        },);
      }

      await insertGenerationAttempts(fixture.db, chatId, parentId, actorId, "quota", "shadow-model", "local-s", {
        status: GenerationStatus.Completed,
        error_message: "HTTP 429 quota exceeded",
        created_at: createdAt,
      },);

      const window = shadowWindow({ now, windowMs: 3 * 3_600_000, },);
      const observations = await collectGenerationAttempts(fixture.db, { window, },);
      expect(observations.length,).toBe(3,);

      const first = await runShadowGradingFromAttempts(fixture.db, { rubricVersion: "v1", now, },);
      const regrade = await runShadowGradingFromAttempts(fixture.db, {
        rubricVersion: "v1",
        now,
        previous: { rubricVersion: "v1", idempotencyKey: "shadow:old", },
      },);

      expect(first.created,).toBe(true,);
      expect(regrade.created,).toBe(true,);
      expect(regrade.runId,).not.toBe(first.runId,);
      expect(regrade.stats,).toEqual(first.stats,);

      const rows = await fixture.db.selectFrom("model_characteristics",).selectAll().execute();
      expect(rows.length,).toBe(2,);
      expect(rows.map((row,) => row.rubric_version),).toEqual(["v1", "v1-regrade-1",],);
      for (const row of rows) { expect(row.sample_count,).toBe(3,); }
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
