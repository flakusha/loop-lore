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
import { collectGenerationAttempts, runGradingShadow, shadowWindow, } from "./grading-shadow";
import { gradeModelsFromCompletions, } from "./reaction-grade";

const observedAt = "2026-12-05T12:00:00.000Z";

/** Seed one attributed parent message for attempt rows. */
async function parent(
  db: Parameters<typeof insertGenerationAttempts>[0],
  name: string,
): Promise<{ chatId: string; actorId: string; parentId: string }> {
  const userId = await insertUsers(db, `${name}-user`, name,);
  const actorId = await insertActors(db, "npc",);
  const chatId = await insertChats(db, `${name}-chat`, userId,);
  const parentId = await insertMessages(db, chatId, actorId, "user", "go", {
    status: "confirmed",
    visibility: "visible",
  },);

  return { chatId, actorId, parentId, };
}

describe("limit-labelled attempts are excluded from quality grades", () => {
  test("completion grading writes a distinct non-quality row for 429 attempts", async () => {
    const fixture = await createTestDb();
    try {
      const { chatId, actorId, parentId, } = await parent(fixture.db, "alias-grader",);
      await insertGenerationAttempts(fixture.db, chatId, parentId, actorId, "normal", "m", "p", {
        status: GenerationStatus.Failed,
        error_message: "generic failure",
      },);

      await insertGenerationAttempts(fixture.db, chatId, parentId, actorId, "limited", "m", "p", {
        status: GenerationStatus.Failed,
        error_message: "HTTP 429 quota exceeded",
      },);

      expect(await gradeModelsFromCompletions(fixture.db, observedAt,),).toBe(2,);
      const rows = await fixture.db.selectFrom("model_rankings",).selectAll().execute();
      const quality = rows.find((row,) => row.metric === "completion_rate")!;
      const excluded = rows.find((row,) => row.metric === "completion_rate_limit_excluded")!;
      const qualityMeta = JSON.parse(quality.meta ?? "{}",) as { samples: number };
      expect(qualityMeta.samples,).toBe(1,);
      const meta = JSON.parse(excluded.meta ?? "{}",) as { samples: number; limit_excluded: boolean };
      expect(meta.samples,).toBe(1,);
      expect(meta.limit_excluded,).toBe(true,);
      // The random row id can contain "429" by chance, so scan the graded
      // content only — the id carries no attempt information.
      const gradedContent = rows.map((row,) => ({ ...row, id: "", }));
      expect(JSON.stringify(gradedContent,),).not.toContain("429",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("shadow collection skips 429 attempts and a regrade writes a distinct run", async () => {
    const fixture = await createTestDb();
    try {
      const { chatId, actorId, parentId, } = await parent(fixture.db, "alias-shadow",);
      const createdAt = "2026-12-05 01:00:00";
      await insertGenerationAttempts(fixture.db, chatId, parentId, actorId, "normal", "m", "p", {
        status: GenerationStatus.Failed,
        created_at: createdAt,
      },);

      await insertGenerationAttempts(fixture.db, chatId, parentId, actorId, "limited", "m", "p", {
        status: GenerationStatus.Failed,
        error_message: "429",
        created_at: createdAt,
      },);

      const window = shadowWindow({ now: observedAt, windowMs: 24 * 3_600_000, },);
      const observations = await collectGenerationAttempts(fixture.db, { window, },);
      expect(observations.length,).toBe(1,);

      const options = {
        windowStart: window.from,
        windowEnd: window.to,
        rubricVersion: "v1",
        source: "test",
        now: observedAt,
        observations,
        idempotencyKey: "shadow:alias:key",
      };

      const first = await runGradingShadow(fixture.db, options,);
      const second = await runGradingShadow(fixture.db, {
        ...options,
        regradeOf: { rubricVersion: "v1", idempotencyKey: "shadow:alias:key", },
      },);

      expect(first.created,).toBe(true,);
      expect(second.created,).toBe(true,);
      expect(second.runId,).not.toBe(first.runId,);
      const runRows = fixture.sqlite.query("SELECT idempotency_key FROM grading_runs",).all() as {
        idempotency_key: string;
      }[];

      const keys = runRows.map((row,) => row.idempotency_key);
      expect(keys,).toEqual(["shadow:alias:key", "shadow:alias:key-regrade-1",],);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
