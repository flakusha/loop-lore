// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for `runLlmAssist` — the LLM-assist pass gate + aux integration.
 *
 * Gate tests (unknown/disabled/static actor) run everywhere without an aux
 * double. The aux-dependent proposals need the `callAux` double and are
 * wrapped in `describeOrSkip` so a shared-process `bun test src/` run skips
 * them out loud instead of hitting the real provider registry.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { AuxCallOptions, AuxCallResult, AuxTaskName, } from "../../../aux-pipeline/types";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, } from "../../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import { uid, } from "../../../utils";
import { GrowthEventType, } from "../../spec/growth";
import { runLlmAssist, } from "./llm-assist";

interface CapturedAuxCall {
  task: AuxTaskName;
  messages: ReadonlyArray<string>;
  opts: AuxCallOptions | undefined;
}

let captured: CapturedAuxCall | null = null;

const callAuxMock = mock<
  (
    task: AuxTaskName,
    config: Config,
    db: Kysely<DB>,
    messages: unknown[],
    opts?: AuxCallOptions,
  ) => Promise<AuxCallResult | null>
>(() => Promise.resolve(null,));

if (ISOLATED) {
  mock.module("../../../aux-pipeline", () => ({ callAux: callAuxMock, }),);
}

function auxResult(content: string,): AuxCallResult {
  return { content, model: "m", provider: "mock", latencyMs: 1, promptTokens: 1, completionTokens: 1, };
}

function capture(content: string | null,): void {
  captured = null;
  callAuxMock.mockImplementation((task, _config, _db, messages, opts,) => {
    const textMessages = messages.filter(
      (message,): message is { content: string } =>
        typeof message === "object" && message !== null && "content" in message &&
        typeof message.content === "string",
    ).map((message,) => message.content);

    captured = { task, messages: textMessages, opts, };

    return Promise.resolve(content === null ? null : auxResult(content,),);
  },);
}

describe("runLlmAssist", () => {
  let db: Kysely<DB>;
  let ownerUserId: string;
  let enabledActor: string;
  let disabledActor: string;
  let staticActor: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    ownerUserId = uid();
    await insertUsers(db, `u-${ownerUserId}`, "Owner User", { id: ownerUserId, },);

    enabledActor = uid();
    disabledActor = uid();
    staticActor = uid();
    await insertActors(db, "Enabled Actor", {
      id: enabledActor,
      user_id: ownerUserId,
      owner_id: ownerUserId,
      actor_type: "character",
      // growth_mode defaults to "dynamic" but we set both explicitly
      // to make the intent obvious.
      llm_assist_enabled: 1,
      growth_mode: "dynamic",
    },);

    await insertActors(db, "Disabled Actor", {
      id: disabledActor,
      user_id: ownerUserId,
      owner_id: ownerUserId,
      actor_type: "character",
      llm_assist_enabled: 0,
      growth_mode: "dynamic",
    },);

    await insertActors(db, "Static Actor", {
      id: staticActor,
      user_id: ownerUserId,
      owner_id: ownerUserId,
      actor_type: "character",
      llm_assist_enabled: 1,
      growth_mode: "static",
    },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("returns entryId=null when the actor does not exist", async () => {
    const result = await runLlmAssist(db, {
      actorId: "ghost-actor",
      chatContext: "anything",
    },);

    expect(result,).toEqual({ entryId: null, },);
  });

  test("returns entryId=null when llm_assist_enabled is false", async () => {
    const result = await runLlmAssist(db, {
      actorId: disabledActor,
      chatContext: "anything",
    },);

    expect(result,).toEqual({ entryId: null, },);
  });

  test("returns entryId=null when the actor's growth_mode is 'static'", async () => {
    const result = await runLlmAssist(db, {
      actorId: staticActor,
      chatContext: "anything",
    },);

    expect(result,).toEqual({ entryId: null, },);
  });

  describeOrSkip("aux-backed proposals", () => {
    beforeEach(() => {
      captured = null;
      callAuxMock.mockClear();
      callAuxMock.mockImplementation(() => Promise.resolve(null,));
    },);

    test("inserts a pending observation entry from a valid aux proposal", async () => {
      capture(
        JSON.stringify({
          axis: "arc",
          eventType: GrowthEventType.Observation,
          reason: "user talked about apples",
        },),
      );

      const result = await runLlmAssist(db, {
        actorId: enabledActor,
        chatContext: "user talked about apples",
      },);

      expect(result.entryId,).not.toBeNull();
      expect(typeof result.entryId,).toBe("string",);

      const row = await db
        .selectFrom("growth_log",)
        .where("id", "=", result.entryId!,)
        .selectAll()
        .executeTakeFirst();

      expect(row,).toBeDefined();
      expect(row?.actor_id,).toBe(enabledActor,);
      expect(row?.axis,).toBe("arc",);
      expect(row?.event_type,).toBe(GrowthEventType.Observation,);
      expect(row?.status,).toBe("pending",);
      expect(row?.reason,).toBe("user talked about apples",);

      expect(callAuxMock,).toHaveBeenCalledTimes(1,);
      expect(captured?.task,).toBe("growth-assist",);
      expect(captured?.messages[0],).toContain("arc_stage_proposed",);
      expect(captured?.messages[1],).toContain("user talked about apples",);
      expect(captured?.opts?.maxTokens,).toBe(300,);
      expect(captured?.opts?.temperature,).toBe(0,);
    });

    test("honours the caller-supplied hint.axis and hint.eventType", async () => {
      capture(
        JSON.stringify({
          axis: "arc",
          eventType: GrowthEventType.Observation,
          reason: "ignored model guess",
        },),
      );

      const result = await runLlmAssist(db, {
        actorId: enabledActor,
        chatContext: "user took decisive action",
        hint: { axis: "trait", eventType: GrowthEventType.TraitDrifted, },
      },);

      expect(result.entryId,).not.toBeNull();
      const row = await db
        .selectFrom("growth_log",)
        .where("id", "=", result.entryId!,)
        .selectAll()
        .executeTakeFirst();

      expect(row?.axis,).toBe("trait",);
      expect(row?.event_type,).toBe(GrowthEventType.TraitDrifted,);
    });

    test("returns entryId=null and inserts nothing when no provider answers", async () => {
      capture(null,);

      const result = await runLlmAssist(db, {
        actorId: enabledActor,
        chatContext: "unique-context-for-no-provider-case",
      },);

      expect(result,).toEqual({ entryId: null, },);
      const rows = await db
        .selectFrom("growth_log",)
        .where("actor_id", "=", enabledActor,)
        .where("event_type", "=", GrowthEventType.Observation,)
        .where("reason", "=", "unique-context-for-no-provider-case",)
        .selectAll()
        .execute();

      expect(rows,).toHaveLength(0,);
    });

    test("returns entryId=null when the aux call throws", async () => {
      callAuxMock.mockImplementation(() => Promise.reject(new Error("provider down",),));

      const result = await runLlmAssist(db, {
        actorId: enabledActor,
        chatContext: "user talked about apples",
      },);

      expect(result,).toEqual({ entryId: null, },);
    });

    test("returns entryId=null for invalid JSON or disallowed event types", async () => {
      const badResponses = [
        "not json at all",
        JSON.stringify({ axis: "bogus", eventType: GrowthEventType.Observation, reason: "x", },),
        JSON.stringify({ axis: "arc", eventType: "skill_acquired", reason: "x", },),
        JSON.stringify({ axis: "arc", reason: "missing event type", },),
      ];

      for (const content of badResponses) {
        capture(content,);
        const result = await runLlmAssist(db, {
          actorId: enabledActor,
          chatContext: "user talked about apples",
        },);

        expect(result,).toEqual({ entryId: null, },);
      }
    });

    test("bounds the chat context passed to the aux prompt", async () => {
      capture(null,);

      await runLlmAssist(db, {
        actorId: enabledActor,
        chatContext: "x".repeat(10_000,),
      },);

      const userContent = captured?.messages[1] ?? "";
      expect(userContent.length,).toBeLessThan(4100,);
      expect(userContent,).toContain(`Chat context:\n`,);
    });
  },);
});
