/**
 * Tests for generation controller (input validation and non-DB paths).
 */
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import { GenerationStatus, } from "../db/enums";
import { activeGenerations, } from "./cancellation-manager";
import type { ActiveGeneration, } from "./cancellation-tracker/types";
import { generationRoutes, } from "./controller";
import {
  type ActiveMeCtx,
  handleCancelGeneration,
  handleGenerationStatus,
  handleListActiveGenerations,
  handleOwnActiveCount,
  handleRegenerate,
  handleRetryGeneration,
} from "./generation-routes";
import { getOrCreateBuffer, removeBuffer, } from "./stream-buffer";

/**
 * Tests for generation controller (input validation and non-DB paths).
 */

import type { DB, } from "../db/schema";

// Create test database
import { createTestDb, } from "../test-utils/create-test-db";
import type { TestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../test-utils/insert-helpers";

/**
 * Tests for generation controller (input validation and non-DB paths).
 */
// ── Fixtures ──────────────────────────────────────────────
// Parallel-safety: each test gets its own in-memory DB via createTestDb()
// and unique participant/actor IDs — no shared mutable state.
import { afterEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { earnStoryPoints, getStoryPointBalance, } from "../services/agency/story-points";

/**
 * Tests for generation controller (input validation and non-DB paths).
 */
/**
 * Tests for generation controller (input validation and non-DB paths).
 */
// Create test database
/**
 * Tests for generation controller (input validation and non-DB paths).
 */
// ── Fixtures ──────────────────────────────────────────────
// Parallel-safety: each test gets its own in-memory DB via createTestDb()
// and unique participant/actor IDs — no shared mutable state.
let sqlite: TestDb["sqlite"] | null = null;

const testConfig = createConfigSchema().defaults as Config;

/** Fresh DB with one chat (owner) + one member participant + one outsider. */
async function makeFixtures(): Promise<{ owner: string; member: string; outsider: string; chat: string }> {
  const { db, sqlite: raw, } = await createTestDb();
  testDb = db;
  sqlite = raw;

  ownerId = `owner-${crypto.randomUUID()}`;
  memberId = `member-${crypto.randomUUID()}`;
  outsiderId = `outsider-${crypto.randomUUID()}`;
  chatId = `chat-${crypto.randomUUID()}`;

  await insertUsers(db, `${ownerId}-user`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `${memberId}-user`, "Member", { id: memberId, } as never,);
  await insertUsers(db, `${outsiderId}-user`, "Outsider", { id: outsiderId, } as never,);
  await insertActors(db, "Owner", { id: ownerId, actor_type: "user", user_id: ownerId, } as never,);
  await insertActors(db, "Member", { id: memberId, actor_type: "user", user_id: memberId, } as never,);
  await insertActors(db, "Outsider", { id: outsiderId, actor_type: "user", user_id: outsiderId, } as never,);
  await insertChats(db, "Test Chat", ownerId, { id: chatId, } as never,);
  await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner", } as never,);
  await insertChatParticipants(db, chatId, memberId,);

  return { owner: ownerId, member: memberId, outsider: outsiderId, chat: chatId, };
}

afterEach(() => {
  if (sqlite) { sqlite.close(); }
  sqlite = null;
  testDb = null;
},);

let testDb: Kysely<DB> | null = null;
describe("handleCancelGeneration", () => {
  test("returns 401 when unauthenticated", async () => {
    const res = await handleCancelGeneration({ chatId: "x", }, testDb!,);
    expect(res.status,).toBe(401,);
  });

  test("returns 400 when both chatId and attemptId missing", async () => {
    const { owner, } = await makeFixtures();
    const res = await handleCancelGeneration({}, testDb!, owner,);
    expect(res.status,).toBe(400,);
  });

  test("returns 404 when no active generation for chatId", async () => {
    const { owner, } = await makeFixtures();
    const res = await handleCancelGeneration({ chatId, }, testDb!, owner,);
    expect(res.status,).toBe(404,);
  });

  test("returns 403 for a nonexistent chat", async () => {
    const { owner, } = await makeFixtures();
    const res = await handleCancelGeneration({ chatId: "nonexistent-chat", }, testDb!, owner,);
    expect(res.status,).toBe(403,);
  });

  test("returns 403 for a non-participant cancelling a foreign chat", async () => {
    const { outsider, } = await makeFixtures();
    const res = await handleCancelGeneration({ chatId, }, testDb!, outsider,);
    expect(res.status,).toBe(403,);
  });
});

describe("handleGenerationStatus", () => {
  test("returns 401 when unauthenticated", async () => {
    const res = await handleGenerationStatus("chat-1", testDb!,);
    expect(res.status,).toBe(401,);
  });

  test("returns 400 when chatId missing", async () => {
    const { owner, } = await makeFixtures();
    const res = await handleGenerationStatus("", testDb!, owner,);
    expect(res.status,).toBe(400,);
  });

  test("returns 403 for a non-participant", async () => {
    const { outsider, } = await makeFixtures();
    const res = await handleGenerationStatus(chatId, testDb!, outsider,);
    expect(res.status,).toBe(403,);
  });

  test("returns inactive status for non-generating chat (participant)", async () => {
    const { member, } = await makeFixtures();
    const res = await handleGenerationStatus(chatId, testDb!, member,);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as { isActive: boolean; attemptId: string | null; generation: unknown };
    expect(data.isActive,).toBe(false,);
    expect(data.attemptId,).toBeNull();
    expect(data.generation,).toBeNull();
  });
});

describe("handleListActiveGenerations", () => {
  test("returns 401 when unauthenticated", () => {
    const res = handleListActiveGenerations();
    expect(res.status,).toBe(401,);
  });

  test("returns 403 for a non-admin user", () => {
    const res = handleListActiveGenerations(undefined, "user-1", "user",);
    expect(res.status,).toBe(403,);
  });

  test("returns list structure for admin", async () => {
    const res = handleListActiveGenerations(undefined, "admin-1", "admin",);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as { count: number; generations: unknown[] };
    expect(typeof data.count,).toBe("number",);
    expect(Array.isArray(data.generations,),).toBe(true,);
  });
});

describe("handleOwnActiveCount", () => {
  test("returns 401 when unauthenticated", () => {
    const res = handleOwnActiveCount({ userId: null, userRole: null, } as unknown as ActiveMeCtx,);
    expect(res.status,).toBe(401,);
  });

  test("counts only the caller's active generations", async () => {
    const snapshot = new Map(activeGenerations,);
    try {
      activeGenerations.clear();
      activeGenerations.set("own-active", {
        attemptId: "own-active",
        actorId: "user-1",
        status: GenerationStatus.Streaming,
      } as ActiveGeneration,);

      activeGenerations.set("other-active", {
        attemptId: "other-active",
        actorId: "user-2",
        status: GenerationStatus.Streaming,
      } as ActiveGeneration,);

      const res = handleOwnActiveCount({ userId: "user-1", userRole: "user", } as unknown as ActiveMeCtx,);
      expect(res.status,).toBe(200,);
      const data = (await res.json()) as { count?: unknown };
      expect(data.count,).toBe(1,);
    } finally {
      activeGenerations.clear();
      for (const [id, active,] of snapshot) { activeGenerations.set(id, active,); }
    }
  });
});

describe("handleRetryGeneration", () => {
  test("returns 400 when chatId missing", async () => {
    const { owner, } = await makeFixtures();
    const res = await handleRetryGeneration({}, testDb!, owner,);
    expect(res.status,).toBe(400,);
  });

  test("returns 403 for a non-participant", async () => {
    const { outsider, } = await makeFixtures();
    const res = await handleRetryGeneration({ chatId, }, testDb!, outsider,);
    expect(res.status,).toBe(403,);
  });

  test("returns retry response with defaults (participant)", async () => {
    const { member, } = await makeFixtures();
    const res = await handleRetryGeneration({ chatId, }, testDb!, member,);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as {
      ok: boolean;
      chatId: string;
      resumeFromStep: number;
      totalSteps: number;
    };

    expect(data.ok,).toBe(true,);
    expect(data.chatId,).toBe(chatId,);
    expect(data.resumeFromStep,).toBe(0,);
    expect(data.totalSteps,).toBe(1,);
  });

  test("resumes from specified step when provided without attemptId", async () => {
    const { member, } = await makeFixtures();
    const res = await handleRetryGeneration({ chatId, step: 2, }, testDb!, member,);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as { resumeFromStep: number; totalSteps: number };
    expect(data.resumeFromStep,).toBe(2,);
    expect(data.totalSteps,).toBe(1,);
  });

  test("clamps negative step to 0", async () => {
    const { member, } = await makeFixtures();
    const res = await handleRetryGeneration({ chatId, step: -5, }, testDb!, member,);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as { resumeFromStep: number };
    expect(data.resumeFromStep,).toBe(0,);
  });

  test("chargeStoryPoints=true debits one story point on success", async () => {
    const { member, } = await makeFixtures();
    await earnStoryPoints(testDb!, { actorId: member, amount: 3, },);
    const res = await handleRetryGeneration(
      { chatId, chargeStoryPoints: true, },
      testDb!,
      member,
    );

    expect(res.status,).toBe(200,);
    const bal = await getStoryPointBalance(testDb!, member, null,);
    expect(bal.balance,).toBe(2,);
    expect(bal.spent_total,).toBe(1,);
  });

  test("chargeStoryPoints=true returns 400 when balance is too low", async () => {
    const { member, } = await makeFixtures();
    // No earnStoryPoints — balance is 0, cost is 1.
    const res = await handleRetryGeneration(
      { chatId, chargeStoryPoints: true, },
      testDb!,
      member,
    );

    expect(res.status,).toBe(400,);
  });

  test("chargeStoryPoints omitted/false does not touch the balance", async () => {
    const { member, } = await makeFixtures();
    await earnStoryPoints(testDb!, { actorId: member, amount: 5, },);
    const res = await handleRetryGeneration({ chatId, }, testDb!, member,);
    expect(res.status,).toBe(200,);
    const bal = await getStoryPointBalance(testDb!, member, null,);
    expect(bal.balance,).toBe(5,);
  });
});

describe("handleRegenerate", () => {
  test("returns 401 when unauthenticated", async () => {
    const res = await handleRegenerate({ chatId: "chat-1", }, testDb!, undefined, testConfig,);
    expect(res.status,).toBe(401,);
  });

  test("returns 400 when chatId missing", async () => {
    const { owner, } = await makeFixtures();
    const res = await handleRegenerate({}, testDb!, { userId: owner, }, testConfig,);
    expect(res.status,).toBe(400,);
  });

  test("returns 403 for a non-participant", async () => {
    const { outsider, } = await makeFixtures();
    const res = await handleRegenerate({ chatId, }, testDb!, { userId: outsider, }, testConfig,);
    expect(res.status,).toBe(403,);
  });

  test("returns success with ready flag (participant)", async () => {
    const { member, } = await makeFixtures();
    const res = await handleRegenerate({ chatId, }, testDb!, { userId: member, }, testConfig,);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as { ok: boolean; chatId: string; ready: boolean };
    expect(data.ok,).toBe(true,);
    expect(data.chatId,).toBe(chatId,);
    expect(data.ready,).toBe(true,);
  });
});

let ownerId = "";

let chatId = "";

let memberId = "";

let outsiderId = "";

describe("generation stream negotiation", () => {
  test("negotiates Accept: text/markdown into markdown payloads with Vary: Accept", async () => {
    const { owner, } = await makeFixtures();
    const buf = getOrCreateBuffer(chatId,);
    buf.append("stream-update", { html: "<p>rendered</p>", text: "**raw**", },);
    buf.signalDone();
    try {
      const app = new Elysia()
        .derive(() => ({ userId: owner, userRole: "user", }))
        .use(generationRoutes({ database: testDb!, config: testConfig, },),);

      const res = await app.handle(
        new Request(`http://localhost/api/v1/generation/stream/${chatId}`, {
          headers: { Accept: "text/markdown", },
        },),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("Vary",),).toBe("Accept",);
      const body = await res.text();
      expect(body,).toContain(": format markdown",);
      expect(body,).toContain("data: **raw**",);
    } finally {
      removeBuffer(chatId,);
    }
  });

  test("explicit ?format= takes precedence over Accept", async () => {
    const { owner, } = await makeFixtures();
    const buf = getOrCreateBuffer(chatId,);
    buf.append("stream-update", { html: "<p>rendered</p>", text: "**raw**", },);
    buf.signalDone();
    try {
      const app = new Elysia()
        .derive(() => ({ userId: owner, userRole: "user", }))
        .use(generationRoutes({ database: testDb!, config: testConfig, },),);

      const forcedJson = await app.handle(
        new Request(`http://localhost/api/v1/generation/stream/${chatId}?format=json`, {
          headers: { Accept: "text/markdown", },
        },),
      );

      const jsonBody = await forcedJson.text();
      expect(jsonBody,).not.toContain(": format markdown",);
      expect(jsonBody,).toContain("data: <p>rendered</p>",);

      const forcedMd = await app.handle(
        new Request(`http://localhost/api/v1/generation/stream/${chatId}?format=md`, {
          headers: { Accept: "application/json", },
        },),
      );

      const mdBody = await forcedMd.text();
      expect(mdBody,).toContain(": format markdown",);
      expect(mdBody,).toContain("data: **raw**",);
    } finally {
      removeBuffer(chatId,);
    }
  });
});
