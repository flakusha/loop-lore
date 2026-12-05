// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Seeded in-memory contract for the read-only observations exporter: keyed
 * joins are exact, heuristic joins weak, absent joins unknown; no prompt,
 * content, task or error prose survives into the projection.
 */
import { describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertHarnessCalls,
  insertHarnessQueueTurns,
  insertHarnessRuns,
  insertMessages,
  insertTelemetryEvents,
  insertUsers,
} from "../test-utils/insert-helpers";
import { buildGradingObservations, type GradingObservation, } from "./grading-observations";

const SECRET = "TOP_SECRET_NEVER_EXPORT_1205";

describe("buildGradingObservations", () => {
  it("joins by real ids only and never emits raw content", async () => {
    const { db, sqlite, } = await createTestDb();
    const dir = mkdtempSync(join(tmpdir(), "grading-obs-1205-",),);
    try {
      const userId = await insertUsers(db, "obs-user", "Observer",);
      const actorId = await insertActors(db, "npc",);
      const chatId = await insertChats(db, "obs-chat", userId,);

      const userMessage = await insertMessages(db, chatId, actorId, "user", `${SECRET} prompt`,);
      const messageId = await insertMessages(db, chatId, actorId, "assistant", `${SECRET} answer`, {
        parent_id: userMessage,
        model_id: "m1",
        provider: "local-a",
        status: "confirmed",
        visibility: "visible",
        token_count_prompt: 12,
        idempotency_key: "ik-1",
        created_at: "2026-12-05T00:00:00.000Z",
      },);

      const weakMessage = await insertMessages(db, chatId, actorId, "assistant", `${SECRET} weak answer`, {
        parent_id: userMessage,
        model_id: "m2",
        provider: "local-b",
        status: "confirmed",
        visibility: "visible",
        idempotency_key: "ik-other",
        created_at: "2026-12-05T00:01:00.000Z",
      },);

      const attemptId = await insertGenerationAttempts(
        db,
        chatId,
        userMessage,
        actorId,
        "ik-1",
        "m1",
        "local-a",
        { id: "attempt-exact", status: "completed", prompt_tokens: 12, },
      );

      const weakAttempt = await insertGenerationAttempts(
        db,
        chatId,
        userMessage,
        actorId,
        "ik-mismatch",
        "m2",
        "local-b",
        { id: "attempt-weak", status: "completed", },
      );

      await insertGenerationAttempts(
        db,
        chatId,
        userMessage,
        actorId,
        "ik-orphan",
        "m-orphan",
        "local-z",
        { id: "attempt-orphan", status: "failed", },
      );

      const runId = await insertHarnessRuns(db, `${SECRET} task`, "harness", "2026-12-05T00:00:00.000Z", {
        id: "run-1",
        turn_id: "turn-1",
        model: "m1",
        status: "ok",
        tokens_in: 3,
        tokens_out: 4,
        error: `${SECRET} failure`,
        error_category: null,
      },);

      const callId = await insertHarnessCalls(db, runId, "2026-12-05T00:00:00.000Z", {
        id: "call-1",
        turn_id: "turn-1",
        model: "m1",
        status: "ok",
        tokens_in: 3,
      },);

      await insertHarnessRuns(db, `${SECRET} weak task`, "harness", "2026-12-05T00:02:00.000Z", {
        id: "run-weak",
        turn_id: "turn-weak",
        model: "m3",
        status: "ok",
      },);

      const turnId = await insertHarnessQueueTurns(
        db,
        "batch-1",
        "local-a",
        `${SECRET} queued prompt`,
        chatId,
        actorId,
        userId,
        { id: "turn-row", turn_key: "turn-1", result_message_id: messageId, status: "completed", },
      );

      const eventId = await insertTelemetryEvents(db, "generation.completed", "2026-12-05T00:00:01.000Z", {
        id: "event-joined",
        chat_id: chatId,
        source: "server",
        event_data: JSON.stringify({ model: "m1", provider: "local-a", cachedInputTokens: 42, prompt: SECRET, },),
      },);

      const orphanEvent = await insertTelemetryEvents(db, "generation.failed", "2026-12-05T00:03:00.000Z", {
        id: "event-orphan",
        chat_id: chatId,
        source: "server",
        event_data: JSON.stringify({ nested: SECRET, },),
      },);

      const logPath = join(dir, "executions.jsonl",);
      writeFileSync(
        logPath,
        [
          JSON.stringify({
            run_id: "run-1",
            ts: "2026-12-05T00:00:00.000Z",
            run_ms: 12,
            task: SECRET,
            task_type: "harness",
            model: "m1",
            tools: [],
            tool_count: 0,
            pattern: "",
            pattern_detail: "",
            result: "ok",
            error: SECRET,
            tooling_gap: null,
            cost_usd: null,
            tokens_in: 1,
            tokens_out: 2,
            branch: null,
            pid: null,
            git_sha: null,
            msg: SECRET,
            turn_id: "turn-1",
            profile: "local-a",
          },),
          JSON.stringify({
            run_id: "exec-weak",
            ts: "2026-12-05T00:02:01.000Z",
            run_ms: 9,
            task: SECRET,
            task_type: "harness",
            model: "m3",
            tools: [],
            tool_count: 0,
            pattern: "",
            pattern_detail: "",
            result: "ok",
            error: null,
            tooling_gap: null,
            cost_usd: null,
            tokens_in: 1,
            tokens_out: 1,
            branch: null,
            pid: null,
            git_sha: null,
            msg: null,
            turn_id: "turn-weak",
            profile: "local-a",
          },),
          "not json",
        ].join("\n",),
      );

      const observations = await buildGradingObservations({ db, execLogPath: logPath, },);
      const find = (source: GradingObservation["source"], sourceId: string,): GradingObservation =>
        observations.find((o,) => o.source === source && o.sourceId === sourceId)!;

      expect(find("generation_attempts", attemptId,).join_confidence,).toBe("exact",);
      expect(find("generation_attempts", attemptId,).evidence_refs.messageId,).toBe(messageId,);
      expect(find("messages", messageId,).evidence_refs.attemptId,).toBe(attemptId,);
      expect(find("generation_attempts", weakAttempt,).join_confidence,).toBe("weak",);
      expect(find("generation_attempts", weakAttempt,).evidence_refs.messageId,).toBe(weakMessage,);
      expect(find("generation_attempts", "attempt-orphan",).join_confidence,).toBe("unknown",);
      expect(find("generation_attempts", "attempt-orphan",).evidence_refs.messageId,).toBeUndefined();
      expect(find("harness_queue_turns", turnId,).evidence_refs.messageId,).toBe(messageId,);
      expect(find("harness_queue_turns", turnId,).evidence_refs.harnessRunId,).toBe(runId,);
      expect(find("harness_calls", callId,).join_confidence,).toBe("exact",);
      expect(find("telemetry_events", eventId,).join_confidence,).toBe("weak",);
      expect(find("telemetry_events", eventId,).cachedInputTokens,).toBe(42,);
      expect(find("telemetry_events", orphanEvent,).join_confidence,).toBe("unknown",);
      expect(find("telemetry_events", orphanEvent,).cachedInputTokens,).toBeNull();
      expect(find("exec_log", runId,).join_confidence,).toBe("exact",);
      expect(find("exec_log", runId,).evidence_refs.harnessRunId,).toBe(runId,);
      expect(find("exec_log", "exec-weak",).join_confidence,).toBe("weak",);
      expect(find("exec_log", "exec-weak",).evidence_refs.harnessRunId,).toBeUndefined();

      const wire = JSON.stringify(observations,);
      for (const marker of [SECRET, "queued prompt", "weak answer", "weak task", "nested",]) {
        expect(wire,).not.toContain(marker,);
      }
    } finally {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true, },);
    }
  });
});
