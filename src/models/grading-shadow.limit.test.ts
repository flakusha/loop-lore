// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { GenerationStatus, } from "../db/enums";
import type { TestDb, } from "../test-utils/create-test-db";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import { nextRegradeMarkers, } from "./alias-grade-authority";
import { collectGenerationAttempts, runGradingShadow, } from "./grading-shadow";
import type { GradingObservation, } from "./grading-shadow";

const window = { from: "2026-12-05T00:00:00.000Z", to: "2026-12-05T02:00:00.000Z", };
const witness = "sk-secret-PROMPT-WITNESS-12345678";

async function seedAttempts(fixture: TestDb,): Promise<void> {
  const { db, } = fixture;
  await db.insertInto("users",).values({
    id: "user-limit",
    username: "limit",
    display_name: "Limit",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();

  await db.insertInto("chats",).values({
    id: "chat-limit",
    name: "Limit",
    type: "direct",
    mode: "direct",
    created_by: "user-limit",
  },).execute();

  await db.insertInto("actors",).values({
    id: "actor-limit",
    actor_type: "character",
    display_name: "AI",
    agent_type: "ai",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  await db.insertInto("messages",).values({
    id: "msg-limit",
    chat_id: "chat-limit",
    actor_id: "actor-limit",
    role: "assistant",
    content: "",
    content_type: "text",
    content_format: "markdown",
    content_encoding: "identity",
    status: "confirmed",
    visibility: "visible",
  },).execute();

  const base = {
    chat_id: "chat-limit",
    parent_message_id: "msg-limit",
    actor_id: "actor-limit",
    model_id: "test-model",
    provider: "test",
    created_at: "2026-12-05 01:00:00",
  };

  await db.insertInto("generation_attempts",).values({
    ...base,
    id: "attempt-ok",
    idempotency_key: "ik-ok",
    status: GenerationStatus.Completed,
    generation_time_ms: 100,
    prompt_tokens: 10,
    completion_tokens: 5,
  },).execute();

  await db.insertInto("generation_attempts",).values({
    ...base,
    id: "attempt-429",
    idempotency_key: "ik-429",
    status: GenerationStatus.Failed,
    error_message: `HTTP 429 quota exceeded ${witness}`,
  },).execute();

  await db.insertInto("generation_attempts",).values({
    ...base,
    id: "attempt-generic",
    idempotency_key: "ik-generic",
    status: GenerationStatus.Failed,
    error_message: "connection reset",
  },).execute();
}

describe("shadow collector limit exclusion", () => {
  test("429/quota attempts are skipped; other attempts keep their outcome", async () => {
    const fixture = await createTestDb();
    try {
      await seedAttempts(fixture,);
      const observations = await collectGenerationAttempts(fixture.db, { window, },);

      expect(observations.length,).toBe(2,);
      expect(observations.map((o,) => o.outcome).sort(),).toEqual(["error", "ok",],);
      expect(observations.find((o,) => o.outcome === "ok")?.latencyMs,).toBe(100,);
      expect(JSON.stringify(observations,),).not.toContain(witness,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("regrade rows are distinct and old grade rows stay untouched", async () => {
    const fixture = await createTestDb();
    try {
      const base = {
        windowStart: window.from,
        windowEnd: window.to,
        source: "test",
        now: "2026-12-05T03:00:00.000Z",
      };

      const firstObservation: GradingObservation = {
        provider: "test",
        model: "test-model",
        outcome: "ok",
        latencyMs: 100,
      };

      const first = await runGradingShadow(fixture.db, {
        ...base,
        rubricVersion: "v1",
        idempotencyKey: "grade:v1",
        observations: [firstObservation,],
      },);

      const old = fixture.sqlite.query("SELECT id, rubric_version, sample_count FROM model_characteristics",)
        .all() as Record<string, unknown>[];

      expect(old.length,).toBe(1,);

      const markers = nextRegradeMarkers({ rubricVersion: "v1", idempotencyKey: "grade:v1", }, 2,);
      const second = await runGradingShadow(fixture.db, {
        ...base,
        rubricVersion: markers.rubricVersion,
        idempotencyKey: markers.idempotencyKey,
        observations: [{ ...firstObservation, outcome: "error", },],
      },);

      expect(second.created,).toBe(true,);
      expect(second.runId,).not.toBe(first.runId,);
      const after = fixture.sqlite.query("SELECT id, rubric_version, sample_count FROM model_characteristics",)
        .all() as Record<string, unknown>[];

      expect(after.length,).toBe(2,);
      expect(after.find((row,) => row.id === old[0]!.id),).toEqual(old[0],);
      expect(JSON.stringify(after,),).not.toContain(witness,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
