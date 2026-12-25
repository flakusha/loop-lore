/**
 * Tests for reaction scoring (Beta-Binomial) and grading aggregation.
 */
import { describe, expect, it, } from "bun:test";
import { CancelReason, GenerationStatus, } from "../db/enums";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertHarnessCalls,
  insertHarnessRuns,
  insertMessageReactions,
  insertMessages,
  insertUsers,
} from "../test-utils/insert-helpers";
import { gradeModelsFromCompletions, gradeModelsFromReactions, regradeModelsFromCompletions, } from "./reaction-grade";
import {
  DEFAULT_POSITIVE_EMOJI,
  isPositiveReaction,
  MIN_SAMPLE_FLOOR,
  reactionScore,
  separable,
} from "./reaction-score";

describe("reaction scorer", () => {
  it("pulls small samples toward the prior", () => {
    const tiny = reactionScore({ messages: 1, reactedMessages: 1, },);
    expect(tiny.score,).toBeLessThan(0.5,);
    expect(tiny.published,).toBe(false,);
    // Large sample converges to the naive rate.
    const big = reactionScore({ messages: 1000, reactedMessages: 400, },);
    expect(Math.abs(big.score - 0.4,),).toBeLessThan(0.01,);
    expect(big.published,).toBe(true,);
    expect(MIN_SAMPLE_FLOOR,).toBe(30,);
  });

  it("treats only the explicit positive set as positive", () => {
    for (const emoji of DEFAULT_POSITIVE_EMOJI) {
      expect(isPositiveReaction(emoji,),).toBe(true,);
    }

    expect(isPositiveReaction("🐉",),).toBe(false,);
    expect(isPositiveReaction("💀",),).toBe(false,);
  });

  it("separates only non-overlapping scores", () => {
    const a = reactionScore({ messages: 500, reactedMessages: 250, },);
    const b = reactionScore({ messages: 500, reactedMessages: 100, },);
    expect(separable(a, b,),).toBe(true,);
    expect(separable(a, reactionScore({ messages: 500, reactedMessages: 245, },),),).toBe(false,);
  });
});

describe("reaction grading", () => {
  it("grades per-model rates and ignores unattributed rows", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = await insertUsers(db, "grader", "Grader",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "grade-chat", userId,);
      // 31 attributed messages (above the G>=30 floor), 10 with 👍.
      for (let i = 0; i < 31; i++) {
        const id = await insertMessages(db, chatId, actorId, "assistant", `reply ${i}`, {
          model_id: "qwen3-8b",
          provider: "local-a",
          status: "confirmed",
          visibility: "visible",
        },);

        if (i < 10) {
          await insertMessageReactions(db, id, userId, "👍",);
        }
      }

      // Decorative emoji never counts; unattributed copies never inflate G.
      const decoy = await insertMessages(db, chatId, actorId, "assistant", "dragon", {
        model_id: "qwen3-8b",
        provider: "local-a",
        status: "confirmed",
        visibility: "visible",
      },);

      await insertMessageReactions(db, decoy, userId, "🐉",);
      await insertMessages(db, chatId, actorId, "assistant", "carried copy", {
        status: "confirmed",
        visibility: "visible",
      },);

      expect(await gradeModelsFromReactions(db,),).toBe(1,);
      const rows = await db.selectFrom("model_rankings",).selectAll().execute();
      expect(rows.length,).toBe(1,);
      const row = rows[0]!;
      expect(row.metric,).toBe("reaction_rate",);
      expect(row.basis,).toBe("measured",);
      expect(row.value,).toBeCloseTo(2 / 42, 5,);
      const meta = JSON.parse(row.meta ?? "{}",) as {
        messages: number;
        reacted_messages: number;
        distinct_reactors: number;
        max_user_share: number;
        published: boolean;
      };

      expect(meta.messages,).toBe(32,);
      // One account owns every reaction, so its contribution is capped to one
      // message and the grade stays unpublished no matter the raw count.
      expect(meta.reacted_messages,).toBe(1,);
      expect(meta.distinct_reactors,).toBe(1,);
      expect(meta.max_user_share,).toBe(1,);
      expect(meta.published,).toBe(false,);
    } finally {
      sqlite.close();
    }
  });

  it("caps one user's share and promotes only with multiple distinct reactors", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const heavy = await insertUsers(db, "heavy", "Heavy",);
      const light = await insertUsers(db, "light", "Light",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "cap-chat", heavy,);
      for (let i = 0; i < 31; i++) {
        const id = await insertMessages(db, chatId, actorId, "assistant", `reply ${i}`, {
          model_id: "qwen3-8b",
          provider: "local-a",
          status: "confirmed",
          visibility: "visible",
        },);

        if (i < 8) { await insertMessageReactions(db, id, heavy, "👍",); }
        if (i >= 8 && i < 10) { await insertMessageReactions(db, id, light, "👍",); }
      }

      expect(await gradeModelsFromReactions(db,),).toBe(1,);
      const row = await db.selectFrom("model_rankings",).selectAll().executeTakeFirstOrThrow();
      const meta = JSON.parse(row.meta ?? "{}",) as {
        reacted_messages: number;
        distinct_reactors: number;
        max_user_share: number;
        published: boolean;
      };

      expect(meta.distinct_reactors,).toBe(2,);
      expect(meta.max_user_share,).toBeLessThanOrEqual(0.5,);
      expect(meta.reacted_messages,).toBe(4,);
      expect(meta.published,).toBe(true,);
    } finally {
      sqlite.close();
    }
  });

  it("sees one sample per (message, user, emoji): duplicates are rejected at the database", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = await insertUsers(db, "single-sample", "Single",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "single-chat", userId,);
      const messageId = await insertMessages(db, chatId, actorId, "assistant", "good reply", {
        model_id: "qwen3-8b",
        provider: "local-a",
        status: "confirmed",
        visibility: "visible",
      },);

      await insertMessageReactions(db, messageId, userId, "👍",);
      // The UNIQUE index on (message_id, user_id, emoji) is the backstop:
      // a raced twin insert aborts instead of doubling the sample.
      await expect(insertMessageReactions(db, messageId, userId, "👍",),).rejects.toThrow(/UNIQUE/i,);

      expect(await gradeModelsFromReactions(db,),).toBe(1,);
      const rows = await db.selectFrom("model_rankings",).selectAll().execute();
      expect(rows.length,).toBe(1,);
      const meta = JSON.parse(rows[0]!.meta ?? "{}",) as { messages: number; reacted_messages: number };
      expect(meta.reacted_messages,).toBe(1,);
    } finally {
      sqlite.close();
    }
  });
});

describe("completion grading", () => {
  it("grades attempts and calls with shrinkage, skips user cancels, and never stores raw errors", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = await insertUsers(db, "completion-user", "Completion",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "completion-chat", userId,);
      const parentId = await insertMessages(db, chatId, actorId, "user", "go", {
        status: "confirmed",
        visibility: "visible",
      },);

      const rawError = "SECRET RAW ERROR TEXT";
      for (let i = 0; i < 30; i++) {
        await insertGenerationAttempts(
          db,
          chatId,
          parentId,
          actorId,
          `attempt-${i}`,
          "qwen3-8b",
          "local-a",
          {
            status: i < 25 ? GenerationStatus.Completed : GenerationStatus.Failed,
            error_message: i < 25 ? null : rawError,
          },
        );
      }

      // A user cancel is not a model fault: never enters the denominator.
      await insertGenerationAttempts(db, chatId, parentId, actorId, "user-cancel", "qwen3-8b", "local-a", {
        status: GenerationStatus.Cancelled,
        cancel_reason: CancelReason.UserCancel,
      },);

      const startedAt = "2026-12-05T00:00:00.000Z";
      const runId = await insertHarnessRuns(db, "task", "chat", startedAt, {
        model: "harness-model",
      },);

      for (let i = 0; i < 30; i++) {
        await insertHarnessCalls(db, runId, startedAt, {
          // One call has no attribution: the run's model is the fallback.
          model: i === 0 ? null : "harness-model",
          status: i < 24 ? "ok" : "error",
          error_category: i < 24 ? null : "tooling",
          error: i < 24 ? null : rawError,
        },);
      }

      const observedAt = "2026-12-05T12:00:00.000Z";
      expect(await gradeModelsFromCompletions(db, observedAt,),).toBe(2,);
      expect(await gradeModelsFromCompletions(db, observedAt,),).toBe(0,);

      const rows = await db.selectFrom("model_rankings",).selectAll().execute();
      expect(rows.length,).toBe(2,);
      const completion = rows.find((row,) => row.metric === "completion_rate")!;
      const tool = rows.find((row,) => row.metric === "tool_success_rate")!;
      expect(completion.subject_key,).toBe("local-a|qwen3-8b",);
      expect(completion.value,).toBeCloseTo(26 / 40, 5,);
      expect(tool.subject_key,).toBe("harness-model",);
      expect(tool.scope_key,).toBe("harness",);
      expect(tool.value,).toBeCloseTo(25 / 40, 5,);
      for (const row of rows) {
        const meta = JSON.parse(row.meta ?? "{}",) as { samples: number; published: boolean; sample_floor: number };
        expect(meta.samples,).toBe(30,);
        expect(meta.published,).toBe(true,);
        expect(meta.sample_floor,).toBe(MIN_SAMPLE_FLOOR,);
      }

      expect(JSON.stringify(rows,),).not.toContain(rawError,);
    } finally {
      sqlite.close();
    }
  });

  it("keeps sub-floor completions unpublished and shrunk toward the prior", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = await insertUsers(db, "tiny-user", "Tiny",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "tiny-chat", userId,);
      const parentId = await insertMessages(db, chatId, actorId, "user", "go", {
        status: "confirmed",
        visibility: "visible",
      },);

      await insertGenerationAttempts(db, chatId, parentId, actorId, "tiny-1", "small-model", "local-b", {
        status: GenerationStatus.Completed,
      },);

      await insertGenerationAttempts(db, chatId, parentId, actorId, "tiny-2", "small-model", "local-b", {
        status: GenerationStatus.Failed,
        error_message: "failed",
      },);

      expect(await gradeModelsFromCompletions(db, "2026-12-05T12:00:00.000Z",),).toBe(1,);
      const row = await db.selectFrom("model_rankings",).selectAll().executeTakeFirstOrThrow();
      const meta = JSON.parse(row.meta ?? "{}",) as { samples: number; published: boolean };
      expect(row.metric,).toBe("completion_rate",);
      expect(meta.samples,).toBe(2,);
      expect(meta.published,).toBe(false,);
      expect(row.value,).toBeCloseTo(2 / 12, 5,);
    } finally {
      sqlite.close();
    }
  });

  it("excludes 429/quota-labeled attempts and regrades into distinct rows", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = await insertUsers(db, "quota-user", "Quota",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "quota-chat", userId,);
      const parentId = await insertMessages(db, chatId, actorId, "user", "go", {
        status: "confirmed",
        visibility: "visible",
      },);

      for (let i = 0; i < 10; i++) {
        await insertGenerationAttempts(db, chatId, parentId, actorId, `ok-${i}`, "quota-model", "local-q", {
          status: i < 8 ? GenerationStatus.Completed : GenerationStatus.Failed,
          error_message: i < 8 ? null : "generic failure",
        },);
      }

      const rawLabel = "HTTP 429 quota exceeded sk-secret-raw";
      for (let i = 0; i < 3; i++) {
        await insertGenerationAttempts(db, chatId, parentId, actorId, `quota-${i}`, "quota-model", "local-q", {
          status: GenerationStatus.Completed,
          error_message: rawLabel,
        },);
      }

      const startedAt = "2026-12-05T00:00:00.000Z";
      const runId = await insertHarnessRuns(db, "task", "chat", startedAt, {
        model: "quota-tool",
      },);

      await insertHarnessCalls(db, runId, startedAt, {
        status: "ok",
        error_category: null,
        error: null,
      },);

      await insertHarnessCalls(db, runId, startedAt, {
        status: "ok",
        error_category: "quota_exceeded",
        error: rawLabel,
      },);

      const observedAt = "2026-12-05T12:00:00.000Z";
      expect(await gradeModelsFromCompletions(db, observedAt,),).toBe(4,);

      const regrade = await regradeModelsFromCompletions(db, {
        previous: { rubricVersion: "v1", idempotencyKey: "grade:1", },
        observedAt: "2026-12-05T13:00:00.000Z",
      },);

      expect(regrade.rows,).toBe(2,);
      expect(regrade.excluded,).toBe(4,);
      expect(regrade.markers,).toEqual({
        rubricVersion: "v1-regrade-1",
        idempotencyKey: "grade:1-regrade-1",
      },);

      const rows = await db.selectFrom("model_rankings",).selectAll().execute();
      expect(rows.length,).toBe(6,);
      for (const row of rows.filter((item,) => item.observed_at === observedAt)) {
        const meta = JSON.parse(row.meta ?? "{}",) as {
          samples: number;
          published: boolean;
          limit_excluded: boolean;
        };

        expect(meta.samples,).toBe(
          row.metric === "completion_rate"
            ? 10
            : row.metric === "completion_rate_limit_excluded"
            ? 3
            : 1,
        );

        expect(meta.limit_excluded,).toBe(row.metric.endsWith("_limit_excluded",),);
        expect(row.source_version,).toBeNull();
      }

      for (const row of rows.filter((item,) => item.observed_at === "2026-12-05T13:00:00.000Z")) {
        const meta = JSON.parse(row.meta ?? "{}",) as { samples: number; idempotency_key: string };
        expect(meta.samples,).toBe(row.metric === "tool_success_rate" ? 1 : 10,);
        expect(meta.idempotency_key,).toBe("grade:1-regrade-1",);
        expect(row.source_version,).toBe("v1-regrade-1",);
      }

      expect(JSON.stringify(rows,),).not.toContain(rawLabel,);

      const rerun = await regradeModelsFromCompletions(db, {
        previous: { rubricVersion: "v1", idempotencyKey: "grade:1", },
        observedAt: "2026-12-05T13:00:00.000Z",
      },);

      expect(rerun.rows,).toBe(0,);
      expect(await db.selectFrom("model_rankings",).selectAll().execute(),).toHaveLength(rows.length,);
    } finally {
      sqlite.close();
    }
  });
});
