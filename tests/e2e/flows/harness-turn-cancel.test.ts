// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: direct harness turn cancel HTTP contract.
 *
 * Drives `POST /api/v1/harness/turns/:turnId/cancel` over the real
 * Elysia/test server. The in-flight turn is a controllable in-memory
 * registration (same process singleton the route reads) with a fake
 * cancellable child adapter — no real binaries, no sleeps.
 *
 * Covers: owner success (child-interrupt path), admin success, forbidden
 * ownership, not-found, already-finished, and not-cancellable.
 */

import { createInFlightEntry, registerChild, } from "@/async/in-flight-registry";
import { registerLiveHarnessTurn, } from "@/integrations/harness/live-turns";
import { afterAll, afterEach, beforeAll, describe, expect, test, } from "bun:test";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedChat, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

const ROUTE = "/api/v1/harness/turns";
// Real seeded chat/actor so the non-admin owner path passes thread-binding.
const CHAT_ID = SEED.chat.id;
const ACTOR_ID = SEED.user.id;

interface TurnBody {
  ok: boolean;
  turnId: string;
  state: "cancelled" | "already-finished" | "not-found" | "forbidden" | "not-cancellable";
  message?: string;
}

let server: TestServer;
let admin: ApiClient;
let user: ApiClient;
const unregisters: Array<() => void> = [];

/** Register a controllable in-flight direct turn; returns the unregister + child-cancel spy. */
function registerControllableTurn(input: {
  turnId: string;
  userId: string | null;
  chatId?: string;
  actorId?: string;
  resolvedProfile?: string;
  cancelShared?: () => Promise<void>;
  childCancel?: () => Promise<void> | void;
},): { unregister: () => void; childCancelled: () => boolean; aborts: () => number } {
  const entry = createInFlightEntry();
  let childCancelCount = 0;
  let abortCount = 0;
  entry.abortController.signal.addEventListener("abort", () => {
    abortCount += 1;
  }, { once: true, },);

  const { unregister, } = registerLiveHarnessTurn({
    turnId: input.turnId,
    chatId: input.chatId ?? CHAT_ID,
    userId: input.userId,
    actorId: input.actorId ?? ACTOR_ID,
    command: "fake",
    entry,
    resolvedProfile: input.resolvedProfile,
    cancelShared: input.cancelShared ?? (async () => {}),
  },);

  if (input.childCancel) {
    registerChild(entry, {
      id: "harness:fake-adapter",
      kind: "harness-session",
      cancel: async () => {
        childCancelCount += 1;
        await input.childCancel?.();
      },
    },);
  }

  return { unregister, childCancelled: () => childCancelCount > 0, aborts: () => abortCount, };
}

/** POST cancel and return the raw JSON body regardless of status. */
async function postCancel(
  client: ApiClient,
  turnId: string,
  body?: { chatId?: string },
): Promise<{ status: number; body: TurnBody }> {
  const res = await fetch(`${server.url}${ROUTE}/${encodeURIComponent(turnId,)}/cancel`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `ll_token=${client.token}; csrf_token=${client.csrfToken}`,
      "X-CSRF-Token": client.csrfToken ?? "",
    },
    body: JSON.stringify(body ?? {},),
  },);

  return { status: res.status, body: (await res.json()) as TurnBody, };
}

beforeAll(async () => {
  server = await createTestServer();
  await seedUsers(server.db,);
  await seedChat(server.db,); // gives SEED.user a real participant binding

  admin = createClient(server.url,);
  const adminOk = await admin.loginAs(SEED.admin.username, SEED.admin.password,);
  expect(adminOk,).toBe(true,);

  user = createClient(server.url,);
  const userOk = await user.loginAs(SEED.user.username, SEED.user.password,);
  expect(userOk,).toBe(true,);
},);

afterEach(() => {
  while (unregisters.length > 0) {
    unregisters.pop()?.();
  }
},);

afterAll(async () => {
  if (server) { await server.close(); }
},);

describe("Harness turn cancel E2E (direct HTTP contract)", () => {
  test("owner cancels an in-flight controllable turn => 200 cancelled (child interrupt)", async () => {
    const turnId = "turn-cancel-owner-success";
    const reg = registerControllableTurn({
      turnId,
      userId: SEED.user.id,
      childCancel: async () => {},
    },);

    unregisters.push(reg.unregister,);

    const res = await postCancel(user, turnId, { chatId: CHAT_ID, },);

    expect(res.status,).toBe(200,);
    expect(res.body.ok,).toBe(true,);
    expect(res.body.turnId,).toBe(turnId,);
    expect(res.body.state,).toBe("cancelled",);
    expect(reg.childCancelled(),).toBe(true,);
  });

  test("admin cancels another user's in-flight turn => 200 cancelled", async () => {
    const turnId = "turn-cancel-admin-success";
    const reg = registerControllableTurn({
      turnId,
      userId: SEED.user.id, // owned by normal user
    },);

    unregisters.push(reg.unregister,);

    const res = await postCancel(admin, turnId, { chatId: CHAT_ID, },);

    expect(res.status,).toBe(200,);
    expect(res.body.ok,).toBe(true,);
    expect(res.body.turnId,).toBe(turnId,);
    expect(res.body.state,).toBe("cancelled",);
    expect(reg.aborts(),).toBe(1,); // no child/profile: abort-only path
  });

  test("non-owner non-admin is forbidden => 403", async () => {
    const turnId = "turn-cancel-forbidden-owner";
    const reg = registerControllableTurn({
      turnId,
      userId: SEED.admin.id, // owned by admin
      childCancel: async () => {},
    },);

    unregisters.push(reg.unregister,);

    const res = await postCancel(user, turnId, { chatId: CHAT_ID, },);

    expect(res.status,).toBe(403,);
    expect(res.body.ok,).toBe(false,);
    expect(res.body.turnId,).toBe(turnId,);
    expect(res.body.state,).toBe("forbidden",);
    expect(typeof res.body.message,).toBe("string",);
    expect(reg.childCancelled(),).toBe(false,);
  });

  test("unknown turn with no finished run => 404 not-found", async () => {
    const turnId = "turn-cancel-missing-no-run";

    const res = await postCancel(admin, turnId, { chatId: CHAT_ID, },);

    expect(res.status,).toBe(404,);
    expect(res.body.ok,).toBe(false,);
    expect(res.body.turnId,).toBe(turnId,);
    expect(res.body.state,).toBe("not-found",);
    expect(res.body.message,).toBe(`harness turn "${turnId}" is unknown`,);
  });

  test("unknown in-memory turn but finished run exists => 200 already-finished", async () => {
    const turnId = "turn-cancel-already-finished";
    const now = new Date().toISOString();
    await server.db
      .insertInto("harness_runs",)
      .values({
        id: "a0000016-0000-4000-a000-0000000000f1",
        status: "ok",
        task: "test",
        task_type: "chat.turn",
        turn_id: turnId,
        chat_id: CHAT_ID,
        actor_id: ACTOR_ID,
        started_at: now,
        ended_at: now,
      },)
      .execute();

    const res = await postCancel(admin, turnId, { chatId: CHAT_ID, },);

    expect(res.status,).toBe(200,);
    expect(res.body.ok,).toBe(true,);
    expect(res.body.turnId,).toBe(turnId,);
    expect(res.body.state,).toBe("already-finished",);
  });

  test("shared-cancel adapter refusal => 409 not-cancellable", async () => {
    const turnId = "turn-cancel-not-cancellable";
    const reg = registerControllableTurn({
      turnId,
      userId: SEED.admin.id,
      resolvedProfile: "fake-acp",
      cancelShared: async () => {
        throw new Error("adapter refused",);
      },
    },);

    unregisters.push(reg.unregister,);

    const res = await postCancel(admin, turnId, { chatId: CHAT_ID, },);

    expect(res.status,).toBe(409,);
    expect(res.body.ok,).toBe(false,);
    expect(res.body.turnId,).toBe(turnId,);
    expect(res.body.state,).toBe("not-cancellable",);
    expect(res.body.message,).toContain("adapter refused",);
  });
});
