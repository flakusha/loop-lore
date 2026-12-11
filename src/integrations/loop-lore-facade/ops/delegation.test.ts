// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/delegation.test.ts — `delegate_task`
// over the real queue-store on a :memory: database.
//
// Slice-1 acceptance, each through runFacadeOp:
//  - spawn validates (400 on a bad body / unknown action) and clamps budgets
//  - depth-2 spawn is rejected (a child may not delegate further)
//  - list shows the caller's child; cancel stops it
//  - a running turn is hard-stopped by cancel/stop (Option C); steer queues a follow-up row
//  - principal A's child is invisible to principal B (404/empty, never 403)
//
// Resource contract (parallel-safe): one :memory: SQLite per file via
// createTestDb, no ports, no env, no sleeps.

import { Value, } from "@sinclair/typebox/value";
import { beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { principalKind, } from "../../../middleware/principal-kind";
import { createRequestContext, } from "../../../middleware/types";
import { createTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../../test-utils/insert-helpers";
import { createFacadeRegistry, runFacadeOp, } from "../registry";
import { facadeContextFromRequestContext, } from "../types";
import { DEFAULT_DELEGATION_CAPS, DelegateTaskBody, type DelegationCaps, registerDelegateTaskOps, } from "./delegation";

const ALICE = "deleg-alice";
const BOB = "deleg-bob";
const CHAT = "deleg-chat-1";
const BOB_CHAT = "deleg-chat-bob";
const SHARED_CHAT = "deleg-chat-shared";
const ACTOR_A = "deleg-actor-a";
const ACTOR_B = "deleg-actor-b";

let testDb: TestDb;
let db: Kysely<DB>;
let config: Config;

beforeAll(async () => {
  createLogger({ level: "error", },);
  testDb = await createTestDb();
  db = testDb.db;
  config = {} as Config;

  await insertUsers(db, ALICE, "Deleg Alice", { id: ALICE, },);
  await insertUsers(db, BOB, "Deleg Bob", { id: BOB, },);
  await insertChats(db, "deleg-chat", ALICE, { id: CHAT, },);
  await insertChats(db, "deleg-bob-chat", BOB, { id: BOB_CHAT, },);
  await insertChats(db, "deleg-shared-chat", ALICE, { id: SHARED_CHAT, },);
  await insertActors(db, "Bob Persona", { id: BOB, user_id: BOB, owner_id: BOB, },);
  await insertChatParticipants(db, SHARED_CHAT, BOB,);
  await insertActors(db, "Alice Actor", { id: ACTOR_A, owner_id: ALICE, },);
  await insertActors(db, "Bob Actor", { id: ACTOR_B, owner_id: BOB, },);
},);

function buildRegistry(caps: DelegationCaps = DEFAULT_DELEGATION_CAPS,): ReturnType<typeof createFacadeRegistry> {
  const registry = createFacadeRegistry();
  registerDelegateTaskOps(registry, { database: db, config, }, caps,);
  return registry;
}

function ctxFor(userId: string,): ReturnType<typeof facadeContextFromRequestContext> {
  const rc = createRequestContext({
    userId,
    userRole: "user",
    sessionId: null,
    principalKind: principalKind("user",),
  },);

  return facadeContextFromRequestContext({ ...rc, requestId: "req-deleg-1", }, db, config,);
}

function spawnBody(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    action: "spawn",
    profile: "test-profile",
    prompt: "do the thing",
    chatId: CHAT,
    actorId: ACTOR_A,
    ...overrides,
  };
}

async function spawnAs(
  userId: string,
  overrides: Record<string, unknown> = {},
  caps?: DelegationCaps,
): Promise<{ status: number; json: any }> {
  const result = await runFacadeOp(buildRegistry(caps,), ctxFor(userId,), "delegate_task", spawnBody(overrides,),);
  return { status: result.status, json: result.json as any, };
}

async function queuedCountFor(prompt: string,): Promise<number> {
  const rows = await db.selectFrom("harness_queue_turns",)
    .select("id",)
    .where("prompt", "=", prompt,)
    .execute();

  return rows.length;
}

describe("delegate_task spawn", () => {
  test("the published body schema is one object (MCP tools/list requires type: object)", async () => {
    expect(Value.Check(DelegateTaskBody, spawnBody(),),).toBe(true,);
    expect(Value.Check(DelegateTaskBody, { action: "steer", },),).toBe(true,);
  });

  test("rejects a body missing the prompt with 400", async () => {
    const { prompt: _drop, ...noPrompt } = spawnBody();
    const result = await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", noPrompt,);
    expect(result.ok,).toBe(false,);
    expect(result.status,).toBe(400,);
  });

  test("rejects a steer missing delegationId with 400 (strict per-action schema)", async () => {
    const result = await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", { action: "steer", },);
    expect(result.ok,).toBe(false,);
    expect(result.status,).toBe(400,);
  });

  test("clamps budgets to the ceiling instead of rejecting", async () => {
    const caps: DelegationCaps = { ...DEFAULT_DELEGATION_CAPS, maxStepsCeiling: 100, maxTimeoutMsCeiling: 60_000, };
    const { status, json, } = await spawnAs(ALICE, {
      maxSteps: 10_000,
      timeoutMs: 9_999_999,
      prompt: "clamped budget",
    }, caps,);

    expect(status,).toBe(201,);
    expect(await queuedCountFor("clamped budget",),).toBe(1,);
    expect(json.maxSteps,).toBe(100,);
    expect(json.timeoutMs,).toBe(60_000,);
    expect(json.budgetClamped,).toBe(true,);
    expect(json.depth,).toBe(1,);
  });

  test("carries a bare worktree ref into the queued row (never a path)", async () => {
    const { status, json, } = await spawnAs(ALICE, {
      prompt: "deleg-worktree-carry",
      worktreeRef: "feature-x",
    },);

    expect(status,).toBe(201,);
    expect(Value.Check(DelegateTaskBody, spawnBody({ worktreeRef: "feature-x", },),),).toBe(true,);
    expect(Value.Check(DelegateTaskBody, spawnBody({ worktreeRef: "/etc/passwd", },),),).toBe(true,);

    const row = await db.selectFrom("harness_queue_turns",)
      .select(["id", "worktree_ref",],)
      .where("id", "=", (json as { delegationId: string }).delegationId,)
      .executeTakeFirst();

    expect(row?.worktree_ref,).toBe("feature-x",);

    // The cap of 5 is shared with the other tests in this file; release the
    // child so the later list/cancel cases still see headroom.
    await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", {
      action: "cancel",
      delegationId: (json as { delegationId: string }).delegationId,
    },);
  });

  test("answers 403 while the master switch is off", async () => {
    const { status, json, } = await spawnAs(
      ALICE,
      {},
      { ...DEFAULT_DELEGATION_CAPS, enabled: false, },
    );

    expect(status,).toBe(403,);
    expect((json as any).error,).toBe("delegation_disabled",);
  });

  test("rejects a depth-2 spawn from a delegated child", async () => {
    const parent = await spawnAs(ALICE,);
    expect(parent.status,).toBe(201,);
    const child = await runFacadeOp(
      buildRegistry(),
      ctxFor(ALICE,),
      "delegate_task",
      spawnBody({
        parentDelegationId: (parent.json as any).delegationId,
      },),
    );

    expect(child.ok,).toBe(false,);
    expect(child.status,).toBe(400,);
    expect((child.json as any).error,).toBe("depth_exceeded",);
  });

  test("answers 429 past the active-children cap", async () => {
    const caps: DelegationCaps = { ...DEFAULT_DELEGATION_CAPS, maxActiveChildren: 1, };
    const first = await spawnAs(BOB, { actorId: ACTOR_B, chatId: BOB_CHAT, }, caps,);
    expect(first.status,).toBe(201,);
    const second = await spawnAs(BOB, { actorId: ACTOR_B, chatId: BOB_CHAT, }, caps,);
    expect(second.status,).toBe(429,);
  });

  test("accepts a chat where the caller is a participant", async () => {
    const { status, } = await spawnAs(BOB, {
      actorId: ACTOR_B,
      chatId: SHARED_CHAT,
      prompt: "participant chat",
    },);

    expect(status,).toBe(201,);
    expect(await queuedCountFor("participant chat",),).toBe(1,);
  });

  test("refuses a foreign chat without enqueueing", async () => {
    const { status, json, } = await spawnAs(BOB, { actorId: ACTOR_B, prompt: "foreign chat", },);
    expect(status,).toBe(404,);
    expect(json.message,).toBe("chat not found",);
    expect(await queuedCountFor("foreign chat",),).toBe(0,);
  });

  test("refuses an unknown chat without enqueueing", async () => {
    const { status, json, } = await spawnAs(ALICE, {
      chatId: "deleg-chat-missing",
      prompt: "missing chat",
    },);

    expect(status,).toBe(404,);
    expect(json.message,).toBe("chat not found",);
    expect(await queuedCountFor("missing chat",),).toBe(0,);
  });
});

describe("delegate_task list/cancel", () => {
  test("list shows the caller's outstanding child", async () => {
    const spawned = await spawnAs(ALICE, { prompt: "list me", },);
    expect(spawned.status,).toBe(201,);
    const listed = await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", { action: "list", },);
    expect(listed.ok,).toBe(true,);
    const rows = (listed.json as any).delegations as Array<{ delegationId: string }>;
    expect(rows.map((row,) => row.delegationId),).toContain((spawned.json as any).delegationId,);
  });

  test("cancel stops a queued child and it leaves the list", async () => {
    const spawned = await spawnAs(ALICE, { prompt: "cancel me", },);
    const id = (spawned.json as any).delegationId as string;
    const cancelled = await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", {
      action: "cancel",
      delegationId: id,
    },);

    expect(cancelled.ok,).toBe(true,);
    expect((cancelled.json as any).status,).toBe("cancelled",);
    const listed = await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", { action: "list", },);
    const rows = (listed.json as any).delegations as Array<{ delegationId: string }>;
    expect(rows.map((row,) => row.delegationId),).not.toContain(id,);
  });

  test("cancel hard-stops a running child (two-command model)", async () => {
    const spawned = await spawnAs(ALICE, { prompt: "already running", },);
    const id = (spawned.json as any).delegationId as string;
    await db.updateTable("harness_queue_turns",).set({ status: "running", },).where("id", "=", id,).execute();
    const cancelled = await runFacadeOp(buildRegistry(), ctxFor(ALICE,), "delegate_task", {
      action: "cancel",
      delegationId: id,
    },);

    expect(cancelled.ok,).toBe(true,);
    expect(cancelled.status,).toBe(200,);
    expect((cancelled.json as any).status,).toBe("cancelled",);
    expect((cancelled.json as any).hardStop,).toBe(true,);
    const row = await db.selectFrom("harness_queue_turns",)
      .select("status",)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(row?.status,).toBe("cancelled",);
  });

  test("principal B sees nothing of principal A's child", async () => {
    const spawned = await spawnAs(ALICE, { prompt: "alice only", actorId: ACTOR_A, },);
    const id = (spawned.json as any).delegationId as string;
    const listed = await runFacadeOp(buildRegistry(), ctxFor(BOB,), "delegate_task", { action: "list", },);
    const rows = (listed.json as any).delegations as Array<{ delegationId: string }>;
    expect(rows.map((row,) => row.delegationId),).not.toContain(id,);
    // 404, never 403 — existence must not leak across principals.
    const cancelled = await runFacadeOp(buildRegistry(), ctxFor(BOB,), "delegate_task", {
      action: "cancel",
      delegationId: id,
    },);

    expect(cancelled.ok,).toBe(false,);
    expect(cancelled.status,).toBe(404,);
  });
});

describe("delegate_task steer/stop", () => {
  async function spawnBob(prompt: string,): Promise<string> {
    const spawned = await spawnAs(BOB, { actorId: ACTOR_B, chatId: BOB_CHAT, prompt, },);
    expect(spawned.status,).toBe(201,);
    return (spawned.json as any).delegationId as string;
  }

  async function opAs(
    userId: string,
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; status: number; json: any }> {
    const result = await runFacadeOp(buildRegistry(), ctxFor(userId,), "delegate_task", body,);
    return { ok: result.ok, status: result.status, json: result.json as any, };
  }

  async function rowOf(id: string,): Promise<{ status: string; prompt: string; turn_key: string | null } | undefined> {
    return await db.selectFrom("harness_queue_turns",)
      .select(["status", "prompt", "turn_key",],)
      .where("id", "=", id,)
      .executeTakeFirst();
  }

  test("steer on a queued child queues a follow-up row and leaves the child untouched", async () => {
    const id = await spawnBob("steer queued target",);
    const steered = await opAs(BOB, { action: "steer", delegationId: id, instruction: "prefer the blue path", },);
    expect(steered.ok,).toBe(true,);
    expect(steered.status,).toBe(201,);
    expect(steered.json.consumedAt,).toBe("next_turn_boundary",);
    const followUpId = steered.json.followUpDelegationId as string;
    const follow = await rowOf(followUpId,);
    expect(follow?.status,).toBe("queued",);
    expect(follow?.turn_key,).toBe(`delegate:${followUpId}:from:${id}`,);
    expect(follow?.prompt,).toContain("prefer the blue path",);
    const original = await rowOf(id,);
    expect(original?.status,).toBe("queued",);
    expect(original?.prompt,).toBe("steer queued target",);
    await opAs(BOB, { action: "cancel", delegationId: followUpId, },);
    await opAs(BOB, { action: "cancel", delegationId: id, },);
  });

  test("steer on a running child does not interrupt it; stop hard-stops it and drops the steer", async () => {
    const id = await spawnBob("steer running target",);
    await db.updateTable("harness_queue_turns",).set({ status: "running", },).where("id", "=", id,).execute();
    const steered = await opAs(BOB, { action: "steer", delegationId: id, prompt: "use the prompt alias", },);
    expect(steered.status,).toBe(201,);
    expect((await rowOf(id,))?.status,).toBe("running",);
    const stopped = await opAs(BOB, { action: "stop", delegationId: id, },);
    expect(stopped.ok,).toBe(true,);
    expect(stopped.json.status,).toBe("cancelled",);
    expect(stopped.json.hardStop,).toBe(true,);
    expect((await rowOf(id,))?.status,).toBe("cancelled",);
    expect((await rowOf(steered.json.followUpDelegationId,))?.status,).toBe("cancelled",);
  });

  test("steer without an instruction answers 400; finished child answers 409", async () => {
    const id = await spawnBob("steer terminal target",);
    const missing = await opAs(BOB, { action: "steer", delegationId: id, },);
    expect(missing.status,).toBe(400,);
    expect(missing.json.error,).toBe("steer_instruction_required",);
    await opAs(BOB, { action: "cancel", delegationId: id, },);
    const late = await opAs(BOB, { action: "steer", delegationId: id, instruction: "too late", },);
    expect(late.status,).toBe(409,);
    expect(late.json.error,).toBe("already_finished",);
  });

  test("principal B cannot steer a child of principal A (404)", async () => {
    const spawned = await spawnAs(ALICE, { prompt: "alice steer target", },);
    const id = (spawned.json as any).delegationId as string;
    const steered = await opAs(BOB, { action: "steer", delegationId: id, instruction: "snoop", },);
    expect(steered.ok,).toBe(false,);
    expect(steered.status,).toBe(404,);
    await opAs(ALICE, { action: "cancel", delegationId: id, },);
  });
});
