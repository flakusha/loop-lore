// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the chat-surface harness queue enqueue
 * (TASK-chat-queue-enqueue-member-gated-per-user-cap): membership admission,
 * session/path binding, atomic per-user cap enforcement (including concurrent
 * enqueue), and the existing validation/credential error envelopes.
 *
 * Resource contract (parallel-safe): one in-memory migrated DB per test, the
 * process-shared queue singleton reset around every test, maxConcurrent 0 so
 * test turns remain `queued` and no dispatch seam is needed.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import {
  initHarnessTurnQueue,
  MAX_CHAT_ACTIVE_TURNS_PER_USER,
  resetHarnessTurnQueue,
} from "../../integrations/harness/queue";
import { type HarnessRuntime, } from "../../integrations/harness/runtime";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { harnessChatQueueRoutes, } from "./chat-queue";

const FAKE_RUNTIME = {} as HarnessRuntime;
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
const STRANGER_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN_ID = "44444444-4444-4444-8444-444444444444";
const CHAT_ID = "55555555-5555-4555-8555-555555555555";
const ACTOR_ID = "66666666-6666-4666-8666-666666666666";
const UNKNOWN_CHAT_ID = "99999999-9999-4999-8999-999999999999";

let fixture: TestDb;

function composeQueue(): void {
  resetHarnessTurnQueue();
  initHarnessTurnQueue({
    database: fixture.db,
    runtime: () => FAKE_RUNTIME,
    maxConcurrent: 0,
  },);
}

function appFor(userId: string | null, role: string | null,) {
  return new Elysia()
    .derive(() => ({ userId, userRole: role, }))
    .use(harnessChatQueueRoutes({ database: fixture.db, },),);
}

function hitAs(
  userId: string | null,
  role: string | null,
  body: unknown,
  chatId = CHAT_ID,
): Promise<Response> {
  return appFor(userId, role,).handle(
    new Request(
      `http://localhost/api/v1/chats/${chatId}/harness/queue`,
      {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },
    ),
  );
}

function turnOf(prompt: string,) {
  return { profile: "omp", prompt, actorId: ACTOR_ID, };
}

function bodyWith(prompt: string,) {
  return { turns: [turnOf(prompt,),], };
}

async function queueRows() {
  return fixture.db
    .selectFrom("harness_queue_turns",)
    .select(["chat_id", "requested_by", "requested_role", "actor_id", "status",],)
    .execute();
}

beforeEach(async () => {
  fixture = await createTestDb();
  initHarnessAdminSettings({
    enabled: true,
    profiles: [{
      name: "omp",
      command: ["fake",],
      tiers: { good: { model: "zai/glm", capabilities: ["tools",], }, },
    },],
  },);

  for (
    const [id, name, role,] of [
      [OWNER_ID, "Owner", "user",],
      [MEMBER_ID, "Member", "user",],
      [STRANGER_ID, "Stranger", "user",],
      [ADMIN_ID, "Admin", "admin",],
    ] as const
  ) {
    await insertUsers(fixture.db, `chat-queue-${name.toLowerCase()}`, name, { id, role, } as never,);
    await insertActors(fixture.db, `${name} Actor`, { id, user_id: id, owner_id: id, } as never,);
  }

  await insertActors(fixture.db, "Target Actor", { id: ACTOR_ID, owner_id: OWNER_ID, } as never,);
  await insertChats(fixture.db, "Chat Queue", OWNER_ID, { id: CHAT_ID, visibility: "public", } as never,);
  await insertChatParticipants(fixture.db, CHAT_ID, MEMBER_ID,);
},);

afterEach(async () => {
  resetHarnessTurnQueue();
  resetHarnessAdminSettings();
  await destroyTestDb(fixture,);
},);

describe("harnessChatQueueRoutes", () => {
  it("admits the chat owner, a participant, and an admin.chat holder", async () => {
    composeQueue();

    const owner = await hitAs(OWNER_ID, "user", bodyWith("owner",),);
    const member = await hitAs(MEMBER_ID, "user", bodyWith("member",),);
    const admin = await hitAs(ADMIN_ID, "admin", bodyWith("admin",),);

    expect(owner.status,).toBe(200,);
    expect(member.status,).toBe(200,);
    expect(admin.status,).toBe(200,);

    const rows = await queueRows();
    expect(rows,).toHaveLength(3,);
    expect(rows.find((row,) => row.requested_by === OWNER_ID),).toMatchObject({
      chat_id: CHAT_ID,
      requested_role: "user",
      actor_id: ACTOR_ID,
    },);

    expect(rows.find((row,) => row.requested_by === MEMBER_ID),).toMatchObject({
      chat_id: CHAT_ID,
      requested_role: "user",
      actor_id: ACTOR_ID,
    },);

    expect(rows.find((row,) => row.requested_by === ADMIN_ID),).toMatchObject({
      chat_id: CHAT_ID,
      requested_role: "admin",
      actor_id: ACTOR_ID,
    },);
  });

  it("rejects a non-member even when the chat is public, and rejects an unknown chat", async () => {
    composeQueue();

    const stranger = await hitAs(STRANGER_ID, "user", bodyWith("intruder",),);
    expect(stranger.status,).toBe(404,);
    expect(await stranger.json(),).toMatchObject({ code: "NOT_FOUND", },);

    const unknown = await hitAs(OWNER_ID, "user", bodyWith("missing",), UNKNOWN_CHAT_ID,);
    expect(unknown.status,).toBe(404,);
    expect(await unknown.json(),).toMatchObject({ code: "NOT_FOUND", },);

    expect(await queueRows(),).toHaveLength(0,);
  });

  it("requires an authenticated session", async () => {
    composeQueue();

    const res = await hitAs(null, null, bodyWith("anonymous",),);
    expect(res.status,).toBe(401,);
    expect(await queueRows(),).toHaveLength(0,);
  });

  it("ignores body-supplied chatId, requestedBy, and requestedRole", async () => {
    composeQueue();

    const res = await hitAs(MEMBER_ID, "user", {
      requestedBy: STRANGER_ID,
      requestedRole: "admin",
      turns: [{
        ...turnOf("spoofed",),
        chatId: "foreign-chat",
        requestedBy: STRANGER_ID,
        requestedRole: "admin",
      },],
    },);

    expect(res.status,).toBe(200,);

    const rows = await queueRows();
    expect(rows,).toHaveLength(1,);
    expect(rows[0],).toMatchObject({
      chat_id: CHAT_ID,
      requested_by: MEMBER_ID,
      requested_role: "user",
      actor_id: ACTOR_ID,
    },);
  });

  it("enforces the per-user active-turn cap without blocking other users", async () => {
    composeQueue();
    const fullBatch = {
      turns: Array.from(
        { length: MAX_CHAT_ACTIVE_TURNS_PER_USER, },
        (_, index,) => turnOf(`fill-${index}`,),
      ),
    };

    const fill = await hitAs(MEMBER_ID, "user", fullBatch,);
    expect(fill.status,).toBe(200,);

    const over = await hitAs(MEMBER_ID, "user", bodyWith("over-cap",),);
    expect(over.status,).toBe(429,);
    expect(await over.json(),).toMatchObject({ code: "TOO_MANY_REQUESTS", },);

    const memberRows = (await queueRows()).filter((row,) => row.requested_by === MEMBER_ID);
    expect(memberRows,).toHaveLength(MAX_CHAT_ACTIVE_TURNS_PER_USER,);

    const owner = await hitAs(OWNER_ID, "user", bodyWith("owner still fits",),);
    expect(owner.status,).toBe(200,);
  });

  it("cannot overrun the cap under concurrent enqueues", async () => {
    composeQueue();
    const batch = (prefix: string,) => ({
      turns: Array.from({ length: 6, }, (_, index,) => turnOf(`${prefix}-${index}`,),),
    });

    const responses = await Promise.all([
      hitAs(MEMBER_ID, "user", batch("a",),),
      hitAs(MEMBER_ID, "user", batch("b",),),
    ],);

    const statuses = responses.map((res,) => res.status).sort((a, b,) => a - b);

    expect(statuses,).toEqual([200, 429,],);
    const memberRows = (await queueRows()).filter((row,) => row.requested_by === MEMBER_ID);
    expect(memberRows,).toHaveLength(6,);
  });

  it("rejects invalid bodies, empty batches, and credential-bearing fields", async () => {
    composeQueue();
    const placeholder = "sk-placeholder-chat-queue";

    const invalid = await hitAs(MEMBER_ID, "user", {
      turns: [{ profile: "omp", actorId: ACTOR_ID, },],
    },);

    expect(invalid.status,).toBe(422,);

    const empty = await hitAs(MEMBER_ID, "user", { turns: [], },);
    expect(empty.status,).toBe(400,);

    const credential = await hitAs(MEMBER_ID, "user", {
      turns: [{ ...turnOf("leak",), env: [{ name: "API_TOKEN", value: placeholder, },], },],
      token: placeholder,
    },);

    expect(credential.status,).toBe(400,);
    const text = await credential.text();
    expect(text,).toContain("credential-bearing",);
    expect(text,).not.toContain(placeholder,);

    expect(await queueRows(),).toHaveLength(0,);
  });
});
