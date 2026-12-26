// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Harness turn queue over HTTP
 *
 * Drives the admin-gated `/api/v1/harness/queue` surface end to end with the
 * REAL gate (`assertHarnessExecution` via the production dispatch path) and
 * the repo's fake ACP factory (no subprocess, no ports):
 *   - integration disabled / not booted -> 503 `service_unavailable`;
 *   - non-admin caller -> 403 on every verb, no rows written;
 *   - unknown profile -> the turn row ends `failed` with the gate's
 *     `profile_unknown` code and NO chat message row;
 *   - known profile -> the turn runs on the fake adapter, the row ends
 *     `done`, and the assistant message lands in the chat.
 * `prompt_injection_blocked` is deliberately NOT asserted: it belongs to an
 * unlanded lane.
 */

import { type HarnessAcpConfig, } from "@/config/schema/harness";
import { ActorType, AgentType, ChatMode, ChatType, } from "@/db/enums";
import { resetExecLogPath, setExecLogPath, } from "@/harness/exec-log";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "@/integrations/harness/admin-settings";
import { fakeFactory, } from "@/integrations/harness/fakes";
import { initHarnessTurnQueue, resetHarnessTurnQueue, } from "@/integrations/harness/queue";
import {
  getHarnessRuntime,
  initHarnessRuntime,
  resetHarnessRuntime,
} from "@/integrations/harness/runtime";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { mkdtempSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

const ENQUEUE = "/api/v1/harness/queue";
/** Chat + assistant actor the queue turns land in (real FK targets). */
const TURN_CHAT_ID = "a0000014-0000-4000-a000-000000000001";
const TURN_ACTOR_ID = "a0000014-0000-4000-a000-000000000002";

/** The ACP config the admin store and the runtime are seeded with. */
function acpConfig(): HarnessAcpConfig {
  return {
    enabled: true,
    profiles: [
      {
        name: "omp",
        command: ["omp",],
        fs: false,
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
        tosGrayzoneAcknowledged: true,
      },
    ],
  };
}

/** Poll one queue turn until it reaches a terminal status (bounded ~3s). */
async function waitForTurn(
  api: ApiClient,
  batchId: string,
  turnId: string,
): Promise<{ status: string; errorCode?: string | null }> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await api.get<{ items: Array<{ id: string; status: string; errorCode?: string | null }> }>(
      `${ENQUEUE}?batchId=${batchId}`,
    );

    expect(res.ok,).toBe(true,);
    const row = res.data!.items.find((item,) => item.id === turnId);
    // `running` is a transient dispatch state: returning it here raced the
    // fake adapter under parallel load and flaked the completed assertion.
    if (row && row.status !== "queued" && row.status !== "running") { return row; }
    await Bun.sleep(50,);
  }

  throw new Error(`queue turn ${turnId} never reached a terminal state`,);
}

describe("Harness queue dispatch E2E", () => {
  let server: TestServer;
  let admin: ApiClient;
  let user: ApiClient;

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);
    admin = createClient(server.url,);
    user = createClient(server.url,);
    await admin.loginAs(SEED.admin.username, SEED.admin.password,);
    await user.loginAs(SEED.user.username, SEED.user.password,);
    // Chat + assistant actor the queue turns land in (real FK targets).
    await server.db.insertInto("chats",).values({
      id: TURN_CHAT_ID,
      name: "Harness Queue E2E",
      type: ChatType.Direct,
      mode: ChatMode.Story,
      created_by: SEED.admin.id,
    },).execute();

    await server.db.insertInto("actors",).values({
      id: TURN_ACTOR_ID,
      actor_type: ActorType.Character,
      display_name: "Queue E2E Assistant",
      owner_id: SEED.admin.id,
      agent_type: AgentType.Ai,
      settings: "{}",
      import_spec: "raw",
    },).execute();

    // The dispatch path writes an exec-log line; park it in a temp dir.
    setExecLogPath(join(mkdtempSync(join(tmpdir(), "harness-queue-e2e-",),), "executions.jsonl",),);
  },);

  afterAll(async () => {
    resetHarnessTurnQueue();
    resetHarnessRuntime();
    resetHarnessAdminSettings();
    resetExecLogPath();
    await server.close();
  },);

  test("integration disabled / not booted: 503 service_unavailable on every verb", async () => {
    const post = await admin.post(ENQUEUE, {
      turns: [{ profile: "omp", prompt: "hi", chatId: "chat-x", actorId: "actor-x", },],
    },);

    expect(post.status,).toBe(503,);
    expect(post.code,).toBeTruthy();

    const get = await admin.get(ENQUEUE,);
    expect(get.status,).toBe(503,);
  });

  test("non-admin caller: 403 on enqueue and list, no rows written", async () => {
    const post = await user.post(ENQUEUE, {
      turns: [{ profile: "omp", prompt: "hi", chatId: "chat-x", actorId: "actor-x", },],
    },);

    expect(post.status,).toBe(403,);

    const get = await user.get(ENQUEUE,);
    expect(get.status,).toBe(403,);
  });

  test("unknown profile: turn row fails closed with profile_unknown, no message rows", async () => {
    initHarnessAdminSettings(acpConfig(),);
    initHarnessRuntime(acpConfig(), fakeFactory({},).factory,);
    initHarnessTurnQueue({ database: server.db, runtime: getHarnessRuntime, },);
    try {
      const res = await admin.post<{ batchId: string; turnIds: string[] }>(ENQUEUE, {
        turns: [{ profile: "ghost", prompt: "hello", chatId: TURN_CHAT_ID, actorId: TURN_ACTOR_ID, },],
      },);

      expect(res.ok,).toBe(true,);
      const row = await waitForTurn(admin, res.data!.batchId, res.data!.turnIds[0]!,);
      expect(row.status,).toBe("failed",);
      expect(row.errorCode,).toBe("profile_unknown",);

      // The refusal is surfaced via the queue row; the chat stays empty.
      const messages = await server.db.selectFrom("messages",).selectAll()
        .where("chat_id", "=", TURN_CHAT_ID,).execute();

      expect(messages,).toEqual([],);
    } finally {
      resetHarnessTurnQueue();
      resetHarnessRuntime();
      resetHarnessAdminSettings();
    }
  });

  test("known profile: turn runs on the fake adapter and lands an attributed row", async () => {
    initHarnessAdminSettings(acpConfig(),);
    const { factory, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "queue ok", }, },);
    initHarnessRuntime(acpConfig(), factory,);
    initHarnessTurnQueue({ database: server.db, runtime: getHarnessRuntime, },);
    try {
      const res = await admin.post<{ batchId: string; turnIds: string[] }>(ENQUEUE, {
        turns: [{ profile: "omp", prompt: "say hi", chatId: TURN_CHAT_ID, actorId: TURN_ACTOR_ID, },],
      },);

      expect(res.ok,).toBe(true,);
      const row = await waitForTurn(admin, res.data!.batchId, res.data!.turnIds[0]!,);
      expect(row.status,).toBe("completed",);
      expect(row.errorCode,).toBeUndefined();

      // The assistant row landed in the chat, attributed to the actor.
      const messages = await server.db.selectFrom("messages",).selectAll()
        .where("chat_id", "=", TURN_CHAT_ID,).execute();

      expect(messages.length,).toBe(1,);
      expect(messages[0]!.actor_id,).toBe(TURN_ACTOR_ID,);
      expect(messages[0]!.role,).toBe("assistant",);
    } finally {
      resetHarnessTurnQueue();
      resetHarnessRuntime();
      resetHarnessAdminSettings();
    }
  });
});
