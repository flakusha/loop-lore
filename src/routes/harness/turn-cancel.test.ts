// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the direct harness turn-cancel surface
 * (TASK-harness-turn-cancel, route layer): authentication, status codes and
 * the single JSON body shape `{ ok, turnId, state, message? }` across every
 * cancel outcome. The live-turn registry is seeded directly through
 * `registerLiveHarnessTurn` (no real dispatch, no child process); the DB is
 * a per-test in-memory migrated database. The service layer's own outcomes
 * are covered in src/integrations/harness/turn-cancel.test.ts.
 *
 * Resource contract: ONE in-memory migrated DB per test (own ids), no
 * shared runtime/admin state touched, registry entries unregistered around
 * every test. No ports, no sleeps.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { createInFlightEntry, registerChild, } from "../../async/in-flight-registry";
import { type InFlightEntry, } from "../../async/in-flight-registry";
import { type UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { liveTurnCancelMeta, registerLiveHarnessTurn, } from "../../integrations/harness/live-turns";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { harnessTurnCancelRoutes, } from "./turn-cancel";

let tag = "";
let idCounter = 0;
let fixture: TestDb;
const registered: Array<() => void> = [];

let idCounterFor = 0;
/** Unique row ids per test so reruns never collide. */
function uid(what: string,): string {
  return `${what}-${tag}-${++idCounterFor}`;
}

/** Insert one user with the given role; only id/role matter to the cancel. */
async function insertUser(id: string, role: UserRole,): Promise<void> {
  await fixture.db.insertInto("users",).values({
    id,
    username: `u-${id}`,
    display_name: id,
    role,
    status: "active",
    settings: "{}",
  },).execute();
}

/** Register one live turn on the process registry and track its cleanup. */
function registerTurn(input: {
  turnId: string;
  chatId: string;
  userId: string;
  cancelShared?: () => Promise<void>;
  child?: { cancel: () => Promise<void> };
},): InFlightEntry {
  const entry = createInFlightEntry();
  if (input.child) {
    registerChild(entry, {
      id: `harness:${input.turnId}`,
      kind: "harness-session",
      cancel: input.child.cancel,
    },);
  }

  const { unregister, } = registerLiveHarnessTurn({
    turnId: input.turnId,
    chatId: input.chatId,
    userId: input.userId,
    actorId: uid("actor",),
    profile: "omp",
    entry,
    cancelShared: input.cancelShared ?? (() => undefined),
  },);

  registered.push(unregister,);
  return entry;
}

/** Mount the route plugin over a fixed caller identity. */
function app(userId: string | null, role: string | null,): Elysia {
  return new Elysia({},)
    .derive(() => ({ userId, userRole: role, }))
    .use(harnessTurnCancelRoutes({
      database: fixture.db as unknown as Kysely<DB>,
    },),) as unknown as Elysia;
}

/** POST one cancel request and parse the JSON body. */
async function cancel(input: {
  userId?: string | null;
  role?: string | null;
  turnId: string;
  chatId?: string;
  reason?: string;
  source?: string;
  detail?: string;
},): Promise<{ status: number; body: Record<string, unknown> }> {
  const caller = input.userId === undefined ? `caller-${tag}` : input.userId;
  const body: Record<string, unknown> = {};
  if (input.chatId !== undefined) { body.chatId = input.chatId; }
  if (input.reason !== undefined) { body.reason = input.reason; }
  if (input.source !== undefined) { body.source = input.source; }
  if (input.detail !== undefined) { body.detail = input.detail; }
  const response = await app(caller, input.role ?? "solo",).handle(
    new Request(`http://localhost/api/v1/harness/turns/${input.turnId}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );

  return { status: response.status, body: await response.json() as Record<string, unknown>, };
}

/** Insert one finished harness_runs row witnessing a turn id. */
async function insertFinishedRun(turnId: string, chatId: string,): Promise<void> {
  await fixture.db.insertInto("harness_runs",).values({
    id: uid("run",),
    task: "cancelled-turn witness",
    task_type: "harness",
    turn_id: turnId,
    chat_id: chatId,
    status: "cancelled",
    started_at: new Date().toISOString(),
  } as never,).execute();
}

beforeEach(async () => {
  tag = `t${++idCounter}`;
  idCounterFor = 0;
  fixture = await createTestDb();
},);

afterEach(async () => {
  while (registered.length > 0) { registered.pop()!(); }
  await destroyTestDb(fixture,);
},);

describe("harnessTurnCancelRoutes", () => {
  it("answers an authenticated cancel of a live turn with 200 cancelled", async () => {
    const userId = uid("user",);
    await insertUser(userId, "solo",);
    const entry = registerTurn({
      turnId: "turn-live",
      chatId: uid("chat",),
      userId,
    },);

    const { status, body, } = await cancel({ userId, role: "solo", turnId: "turn-live", },);

    expect(status,).toBe(200,);
    expect(body,).toEqual({ ok: true, turnId: "turn-live", state: "cancelled", meta: { api_version: "1", }, },);
    // No factory child and no resolved profile yet: the abort flag is the
    // signal the turn stops on at its candidate gate.
    expect(entry.abortController.signal.aborted,).toBe(true,);
    expect(entry.abortController.signal.reason,).toBe("cancelled by caller",);
    expect(liveTurnCancelMeta("turn-live",),).toBeUndefined();
  });

  it("forwards reason, source and detail to the live turn", async () => {
    const userId = uid("user",);
    await insertUser(userId, "solo",);
    const turnId = "turn-meta";
    const entry = registerTurn({ turnId, chatId: uid("chat",), userId, },);

    const { status, body, } = await cancel({
      userId,
      role: "solo",
      turnId,
      reason: "user_cancel",
      source: "user",
      detail: "User cancelled generation",
    },);

    expect(status,).toBe(200,);
    expect(body,).toMatchObject({ ok: true, turnId, state: "cancelled", },);
    expect(entry.abortController.signal.reason,).toBe("user_cancel",);
    expect(liveTurnCancelMeta(turnId,),).toEqual({
      reason: "user_cancel",
      source: "user",
      detail: "User cancelled generation",
    },);
  });

  it("reads an unknown turn id as 404 not-found with the shared body shape", async () => {
    const userId = uid("user",);
    await insertUser(userId, "solo",);

    const { status, body, } = await cancel({ userId, turnId: "turn-never-ran", },);

    expect(status,).toBe(404,);
    expect(body,).toMatchObject({ ok: false, turnId: "turn-never-ran", state: "not-found", },);
    expect(typeof body.message,).toBe("string",);
  });

  it("answers a turn whose run row exists with 200 already-finished", async () => {
    const userId = uid("user",);
    const chatId = uid("chat",);
    await insertUser(userId, "solo",);
    await insertFinishedRun("turn-finished", chatId,);

    const { status, body, } = await cancel({ userId, turnId: "turn-finished", chatId, },);

    expect(status,).toBe(200,);
    expect(body,).toEqual({
      ok: true,
      turnId: "turn-finished",
      state: "already-finished",
      meta: { api_version: "1", },
    },);
  });

  it("refuses a non-owner non-admin caller with 403 and leaves the turn live", async () => {
    const ownerId = uid("owner",);
    const foreignId = uid("foreign",);
    await insertUser(ownerId, "solo",);
    await insertUser(foreignId, "user",);
    registerTurn({ turnId: "turn-owned", chatId: uid("chat",), userId: ownerId, },);

    const { status, body, } = await cancel({ userId: foreignId, role: "user", turnId: "turn-owned", },);

    expect(status,).toBe(403,);
    expect(body,).toMatchObject({ ok: false, turnId: "turn-owned", state: "forbidden", },);
    // The turn stays registered: the owner can still cancel it.
    const owner = await cancel({ userId: ownerId, role: "solo", turnId: "turn-owned", },);
    expect(owner.status,).toBe(200,);
    expect(owner.body.state,).toBe("cancelled",);
  });

  it("reads a cancel scoped to a different chat as 404 not-found", async () => {
    const userId = uid("user",);
    await insertUser(userId, "solo",);
    registerTurn({ turnId: "turn-scoped", chatId: uid("chat",), userId, },);

    const { status, body, } = await cancel({
      userId,
      turnId: "turn-scoped",
      chatId: uid("chat",),
    },);

    expect(status,).toBe(404,);
    expect(body,).toMatchObject({ ok: false, turnId: "turn-scoped", state: "not-found", },);
  });

  it("answers a harness that refuses cancel with 409 not-cancellable", async () => {
    const userId = uid("user",);
    await insertUser(userId, "solo",);
    registerTurn({
      turnId: "turn-stuck",
      chatId: uid("chat",),
      userId,
      child: { cancel: () => Promise.reject(new Error("session/cancel failed",),), },
    },);

    const { status, body, } = await cancel({ userId, turnId: "turn-stuck", },);

    expect(status,).toBe(409,);
    expect(body,).toMatchObject({ ok: false, turnId: "turn-stuck", state: "not-cancellable", },);
    expect(String(body.message,),).toContain("session/cancel failed",);
  });

  it("requires an authenticated caller", async () => {
    const { status, body, } = await cancel({ userId: null, turnId: "turn-anon", },);

    expect(status,).toBe(401,);
    expect(body,).toMatchObject({ error: "Unauthorized", code: "UNAUTHORIZED", },);
    expect(body,).not.toHaveProperty("turnId",);
    expect(body,).not.toHaveProperty("state",);
  });

  it("rejects a malformed body with the validation error", async () => {
    const userId = uid("user",);
    await insertUser(userId, "solo",);

    const response = await app(userId, "solo",).handle(
      new Request("http://localhost/api/v1/harness/turns/turn-x/cancel", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ chatId: 123, },),
      },),
    );

    expect(response.status,).toBe(422,);
  });
});
