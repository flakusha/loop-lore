// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for actor-memory citations:
 *   GET  /actors/:actorId/memories/citations?chatId=...
 *   POST /actors/:actorId/memories/:entityId/citation-feedback
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { recordAuditLog, } from "../memory/audit";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActorMemories, insertActors, insertChats, insertUsers, } from "../test-utils/insert-helpers";
import { actorMemoriesRoutes, } from "./actor-memories";
import { actorMemoriesCitationsPlugin, } from "./actor-memories-citations";

const mockConfig = {} as Config;
const BASE = "http://localhost";
const OWNER = "cit-owner";
const OTHER = "cit-other";
const ADMIN = "cit-admin";
const ACTOR_ID = "cit-actor";
const FOREIGN_ACTOR_ID = "cit-foreign-actor";
const CHAT_ID = "cit-chat";
const FOREIGN_CHAT_ID = "cit-foreign-chat";

let db: Kysely<DB>;
let sqlite: Database;

/** Mount the full actor-memories surface so mount order + audit hook are real. */
function createApp(userId: string | null, userRole: string | null = "user",): Elysia {
  return new Elysia({ name: "test-memory-citations", },)
    .derive(() => ({ userId, userRole, }))
    .use(actorMemoriesRoutes({ database: db, config: mockConfig, },),) as unknown as Elysia;
}

/** Send one request through a freshly mounted app with the given identity. */
function send(
  path: string,
  init?: RequestInit,
  userId: string | null = OWNER,
  userRole: string | null = "user",
): Promise<Response> {
  return createApp(userId, userRole,).handle(new Request(`${BASE}${path}`, init,),);
}

/** POST citation feedback for a memory as the given identity. */
function postFeedback(
  actorId: string,
  memoryId: string,
  body: unknown,
  userId: string | null = OWNER,
  userRole: string | null = "user",
): Promise<Response> {
  return send(
    `/api/actors/${actorId}/memories/${memoryId}/citation-feedback`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },
    userId,
    userRole,
  );
}

/** Insert one actor memory row for citation route tests. */
async function insertMemory(
  id: string,
  actorId: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await insertActorMemories(db, actorId, `memory ${id}`, {
    id,
    source_message_ids: null,
    source_message_id: null,
    source_chat_id: null,
    source_chat_ids: null,
    shareability: null,
    ...overrides,
  } as never,);
}

/** Read one memory row as stored in the DB. */
async function getMemoryRow(id: string,) {
  return await db
    .selectFrom("actor_memories",)
    .select(["importance", "shareability", "updated_at",],)
    .where("id", "=", id,)
    .executeTakeFirstOrThrow();
}

/** Read the audit rows recorded for one memory. */
async function getAuditRows(memoryId: string,) {
  return await db
    .selectFrom("memory_audit_log",)
    .selectAll()
    .where("memory_id", "=", memoryId,)
    .execute();
}

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
  await insertUsers(db, "cit-owner", "Owner", { id: OWNER, } as never,);
  await insertUsers(db, "cit-other", "Other", { id: OTHER, } as never,);
  await insertUsers(db, "cit-admin", "Admin", { id: ADMIN, } as never,);
  await insertActors(db, "Owned Actor", {
    id: ACTOR_ID,
    actor_type: "character",
    user_id: OWNER,
    owner_id: OWNER,
  } as never,);

  await insertActors(db, "Foreign Actor", {
    id: FOREIGN_ACTOR_ID,
    actor_type: "character",
    user_id: OTHER,
    owner_id: OTHER,
  } as never,);

  await insertChats(db, "Owned Chat", OWNER, { id: CHAT_ID, visibility: "private", } as never,);
  await insertChats(db, "Foreign Chat", OTHER, { id: FOREIGN_CHAT_ID, visibility: "private", } as never,);
},);

beforeEach(async () => {
  await db.deleteFrom("memory_audit_log",).execute();
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

describe("actorMemoriesCitationsPlugin", () => {
  test("exports an Elysia plugin", () => {
    expect(actorMemoriesCitationsPlugin({ database: db, }, "/api",),).toBeDefined();
  });
});

describe("GET actor-memory citations", () => {
  test("returns the chat-scoped citation history for an owned actor", async () => {
    await insertMemory("mem-read", ACTOR_ID, {
      source_message_ids: JSON.stringify(["msg-1",],),
    },);

    await recordAuditLog(db, [{
      memoryId: "mem-read",
      actorId: ACTOR_ID,
      userId: OWNER,
      action: "inject",
      details: {
        chatId: CHAT_ID,
        turnNumber: 3,
        citations: [{ memoryId: "mem-read", kind: "semantic", reason: "semantic match", },],
      },
    },],);

    const res = await send(`/api/actors/${ACTOR_ID}/memories/citations?chatId=${CHAT_ID}`,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { citations: Array<Record<string, unknown>> };
    expect(body,).toMatchObject({
      citations: [{
        memoryId: "mem-read",
        kind: "semantic",
        reason: "semantic match",
        sourceRef: "message:msg-1",
      },],
    },);

    expect(body.citations,).toHaveLength(1,);
  });

  test("requires authentication", async () => {
    const res = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=${CHAT_ID}`,
      undefined,
      null,
      null,
    );

    expect(res.status,).toBe(401,);
  });

  test("hides foreign actors and inaccessible chats as 404", async () => {
    const foreignActor = await send(
      `/api/actors/${FOREIGN_ACTOR_ID}/memories/citations?chatId=${CHAT_ID}`,
    );

    expect(foreignActor.status,).toBe(404,);

    const foreignChat = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=${FOREIGN_CHAT_ID}`,
    );

    expect(foreignChat.status,).toBe(404,);

    const missingChat = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=does-not-exist`,
    );

    expect(missingChat.status,).toBe(404,);
  });

  test("validates chatId, turnNumber, and limit", async () => {
    const missingChat = await send(`/api/actors/${ACTOR_ID}/memories/citations`,);
    expect(missingChat.status,).toBe(422,);

    const whitespaceChat = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=%20`,
    );

    expect(whitespaceChat.status,).toBe(400,);

    const zeroTurn = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=${CHAT_ID}&turnNumber=0`,
    );

    expect(zeroTurn.status,).toBe(422,);

    const badTurn = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=${CHAT_ID}&turnNumber=abc`,
    );

    expect(badTurn.status,).toBe(422,);

    const hugeLimit = await send(
      `/api/actors/${ACTOR_ID}/memories/citations?chatId=${CHAT_ID}&limit=201`,
    );

    expect(hugeLimit.status,).toBe(400,);
  });
});

describe("POST citation feedback", () => {
  test("requires authentication and hides foreign actors/memories as 404", async () => {
    await insertMemory("mem-foreign", FOREIGN_ACTOR_ID,);

    const unauth = await postFeedback(
      ACTOR_ID,
      "mem-foreign",
      { deprioritize: true, },
      null,
      null,
    );

    expect(unauth.status,).toBe(401,);

    const foreignActor = await postFeedback(
      FOREIGN_ACTOR_ID,
      "mem-foreign",
      { deprioritize: true, },
    );

    expect(foreignActor.status,).toBe(404,);

    const foreignMemory = await postFeedback(
      ACTOR_ID,
      "mem-foreign",
      { deprioritize: true, },
    );

    expect(foreignMemory.status,).toBe(404,);

    const missingMemory = await postFeedback(
      ACTOR_ID,
      "mem-missing",
      { deprioritize: true, },
    );

    expect(missingMemory.status,).toBe(404,);
  });

  test("rejects an empty body and invalid shareability payloads", async () => {
    await insertMemory("mem-body", ACTOR_ID,);

    const empty = await postFeedback(ACTOR_ID, "mem-body", {},);
    expect(empty.status,).toBe(400,);

    const notEnabled = await postFeedback(ACTOR_ID, "mem-body", { deprioritize: false, },);
    expect(notEnabled.status,).toBe(400,);

    const outOfRange = await postFeedback(ACTOR_ID, "mem-body", {
      shareability: { shareProbability: 1.5, },
    },);

    expect(outOfRange.status,).toBe(422,);

    // TypeBox strips unknown keys instead of rejecting; the handler must
    // ignore them and persist only the known shareability fields.
    const extraKey = await postFeedback(ACTOR_ID, "mem-body", {
      shareability: { shareProbability: 0.6, extra: true, },
    },);

    expect(extraKey.status,).toBe(200,);
    const extraBody = await extraKey.json() as { shareability: string | null };
    expect(JSON.parse(extraBody.shareability!,),).toEqual({
      shareProbability: 0.6,
      trustedActorIds: [],
      blockedActorIds: [],
    },);

    const badIds = await postFeedback(ACTOR_ID, "mem-body", {
      shareability: { trustedActorIds: "not-an-array", },
    },);

    expect(badIds.status,).toBe(422,);
  });

  test("preserves the world-memory admin guard", async () => {
    await insertMemory("mem-world", ACTOR_ID, { scope: "world", importance: 2, },);

    const nonAdmin = await postFeedback(ACTOR_ID, "mem-world", { deprioritize: true, },);
    expect(nonAdmin.status,).toBe(403,);
    expect((await getMemoryRow("mem-world",)).importance,).toBe(2,);
    expect(await getAuditRows("mem-world",),).toHaveLength(0,);

    const admin = await postFeedback(
      ACTOR_ID,
      "mem-world",
      { deprioritize: true, },
      ADMIN,
      "admin",
    );

    expect(admin.status,).toBe(200,);
    expect((await getMemoryRow("mem-world",)).importance,).toBe(1,);
    expect(await getAuditRows("mem-world",),).toHaveLength(1,);
  });

  test("deprioritizes to the integer floor and writes one modify audit row", async () => {
    await insertMemory("mem-floor", ACTOR_ID, { importance: 1, },);

    const first = await postFeedback(ACTOR_ID, "mem-floor", { deprioritize: true, },);
    expect(first.status,).toBe(200,);
    expect(await first.json(),).toMatchObject({
      memoryId: "mem-floor",
      importance: 0,
      shareability: null,
    },);

    const row = await getMemoryRow("mem-floor",);
    expect(row.importance,).toBe(0,);
    const rows = await getAuditRows("mem-floor",);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.action,).toBe("modify",);
    expect(rows[0]?.actor_id,).toBe(ACTOR_ID,);
    expect(rows[0]?.user_id,).toBe(OWNER,);
    const details = JSON.parse(rows[0]!.details,) as Record<string, unknown>;
    expect(details,).toMatchObject({
      reason: "citation_feedback",
      deprioritized: true,
      importanceBefore: 1,
      importanceAfter: 0,
      shareabilityChanged: false,
    },);

    const second = await postFeedback(ACTOR_ID, "mem-floor", { deprioritize: true, },);
    expect(second.status,).toBe(200,);
    expect(await second.json(),).toMatchObject({
      memoryId: "mem-floor",
      importance: 0,
      shareability: null,
    },);

    expect(await getAuditRows("mem-floor",),).toHaveLength(1,);
  });

  test("merges shareability, preserves untouched fields, and audits the mutation", async () => {
    await insertMemory("mem-share", ACTOR_ID, {
      importance: 2,
      shareability: JSON.stringify({
        shareProbability: 0.25,
        trustedActorIds: ["old",],
        blockedActorIds: ["blocked-old",],
      },),
    },);

    const res = await postFeedback(ACTOR_ID, "mem-share", {
      deprioritize: true,
      shareability: {
        shareProbability: 0.75,
        trustedActorIds: ["new-a", "new-b",],
      },
    },);

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      memoryId: string;
      importance: number;
      shareability: string | null;
    };

    expect(body.memoryId,).toBe("mem-share",);
    expect(body.importance,).toBe(1,);
    expect(body.shareability,).not.toBeNull();
    expect(JSON.parse(body.shareability!,),).toEqual({
      shareProbability: 0.75,
      trustedActorIds: ["new-a", "new-b",],
      blockedActorIds: ["blocked-old",],
    },);

    const row = await getMemoryRow("mem-share",);
    expect(row.importance,).toBe(1,);
    expect(row.shareability,).toBe(body.shareability,);

    const rows = await getAuditRows("mem-share",);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.action,).toBe("modify",);
    const details = JSON.parse(rows[0]!.details,) as Record<string, unknown>;
    expect(details,).toMatchObject({
      reason: "citation_feedback",
      deprioritized: true,
      importanceBefore: 2,
      importanceAfter: 1,
      shareabilityChanged: true,
    },);
  });

  test("serializes defaults for a null shareability and skips audit on no-op", async () => {
    await insertMemory("mem-share-default", ACTOR_ID, { importance: 3, },);
    const first = await postFeedback(ACTOR_ID, "mem-share-default", {
      shareability: { blockedActorIds: ["x",], },
    },);

    expect(first.status,).toBe(200,);
    const body = await first.json() as { importance: number; shareability: string | null };
    expect(body.importance,).toBe(3,);
    expect(JSON.parse(body.shareability!,),).toEqual({
      shareProbability: 0.5,
      trustedActorIds: [],
      blockedActorIds: ["x",],
    },);

    expect(await getAuditRows("mem-share-default",),).toHaveLength(1,);

    await db.deleteFrom("memory_audit_log",).execute();
    const noop = await postFeedback(ACTOR_ID, "mem-share-default", {
      shareability: { blockedActorIds: ["x",], },
    },);

    expect(noop.status,).toBe(200,);
    expect(await getAuditRows("mem-share-default",),).toHaveLength(0,);
  });
});
