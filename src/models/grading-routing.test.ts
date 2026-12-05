/**
 * Tests for the grading->routing board-score bridge.
 */
import { describe, expect, it, } from "bun:test";
import { createTestDb, } from "../test-utils/create-test-db";
import { loadGradingBoardScores, } from "./grading-routing";
import { recordRanking, } from "./rankings";

const observedAt = "2026-12-05T00:00:00.000Z";

describe("loadGradingBoardScores", () => {
  it("returns board score for a published reaction_rate row (model id + full subjectKey)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "local",
        subjectKey: "local-a|qwen3-8b",
        metric: "reaction_rate",
        value: 0.42,
        unit: "rate",
        basis: "measured",
        source: "loop-lore",
        observedAt,
        meta: { messages: 40, reacted_messages: 12, published: true, sample_floor: 30, },
      },);

      const scores = await loadGradingBoardScores(db,);

      expect(scores.get("qwen3-8b",),).toBeCloseTo(0.42, 8,);
      expect(scores.get("local-a|qwen3-8b",),).toBeCloseTo(0.42, 8,);
    } finally {
      sqlite.close();
    }
  });

  it("omits unpublished / below-floor rows", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "local",
        subjectKey: "local-a|small-model",
        metric: "reaction_rate",
        value: 0.9,
        unit: "rate",
        basis: "measured",
        source: "loop-lore",
        observedAt,
        meta: { messages: 3, reacted_messages: 3, published: false, sample_floor: 30, },
      },);

      const scores = await loadGradingBoardScores(db,);

      expect(scores.has("small-model",),).toBe(false,);
      expect(scores.has("local-a|small-model",),).toBe(false,);
      expect(scores.size,).toBe(0,);
    } finally {
      sqlite.close();
    }
  });

  it("returns empty map for missing rows (unknown != 0)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const scores = await loadGradingBoardScores(db,);
      expect(scores.size,).toBe(0,);
      expect(scores.get("nope",),).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  it("ignores non-finite values", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      // Raw insert: Kysely/SQLite may reject NaN/Inf via the normal typed path.
      sqlite.prepare(
        `INSERT INTO model_rankings (scope, scope_key, subject_key, metric, value, unit, basis, source, source_version, source_ref, observed_at, expires_at, meta)
         VALUES ('instance','local','local-a|inf-model','reaction_rate',1e999,'rate','measured','loop-lore',NULL,NULL,?,NULL,'{"messages":50,"published":true}')`,
      ).run(observedAt,);

      const scores = await loadGradingBoardScores(db,);

      expect(scores.has("inf-model",),).toBe(false,);
      expect(scores.has("local-a|inf-model",),).toBe(false,);
    } finally {
      sqlite.close();
    }
  });

  it("ignores rows with missing/unknown meta (not promotable)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await db.insertInto("model_rankings",).values({
        scope: "instance",
        scope_key: "local",
        subject_key: "local-a|mystery",
        metric: "reaction_rate",
        value: 0.99,
        unit: "rate",
        basis: "measured",
        source: "loop-lore",
        source_version: null,
        source_ref: null,
        observed_at: observedAt,
        expires_at: null,
        meta: "{}",
      },).execute();

      const scores = await loadGradingBoardScores(db,);
      expect(scores.has("mystery",),).toBe(false,);
    } finally {
      sqlite.close();
    }
  });

  it("uses the newest measured row after a regrade without mutating the old one", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const regradedAt = "2026-12-05T01:00:00.000Z";
      for (
        const [at, value, sourceVersion,] of [
          [observedAt, 0.2, "v1",],
          [regradedAt, 0.75, "v1-regrade-1",],
        ] as const
      ) {
        await recordRanking(db, {
          scope: "instance",
          scopeKey: "local",
          subjectKey: "local-a|qwen3-8b",
          metric: "reaction_rate",
          value,
          unit: "rate",
          basis: "measured",
          source: "loop-lore",
          sourceVersion,
          observedAt: at,
          meta: { messages: 40, published: true, sample_floor: 30, idempotency_key: `grade:${sourceVersion}`, },
        },);
      }

      const scores = await loadGradingBoardScores(db,);
      expect(scores.get("qwen3-8b",),).toBeCloseTo(0.75, 8,);
      const rows = await db.selectFrom("model_rankings",).selectAll().execute();
      expect(rows.length,).toBe(2,);
      expect(rows.find((row,) => row.source_version === "v1")!.value,).toBeCloseTo(0.2, 8,);
    } finally {
      sqlite.close();
    }
  });
});
