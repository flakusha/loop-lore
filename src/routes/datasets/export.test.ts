// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { validateDatasetExport, } from "../../datasets/build";
import { ENCRYPTED_PLACEHOLDER, parseSftJsonl, } from "../../datasets/types";
import { ContentEncoding, MessageRole, MessageStatus, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { datasetExportRoutes, } from "./export";

let dbHandle: TestDb;
let database: Kysely<DB>;

beforeAll(async () => {
  createLogger({ level: "error", },);
  dbHandle = await createTestDb();
  database = dbHandle.db;
},);

afterAll(async () => {
  if (dbHandle?.sqlite) { dbHandle.sqlite.close(); }
},);

beforeEach(async () => {
  await database.deleteFrom("messages",).execute();
  await database.deleteFrom("chat_participants",).execute();
  await database.deleteFrom("chats",).execute();
  await database.deleteFrom("actors",).execute();
  await database.deleteFrom("users",).execute();
},);

async function seedChat(): Promise<void> {
  await insertUsers(database, "owner", "Owner", { id: "u-owner", } as never,);
  await insertUsers(database, "other", "Other", { id: "u-other", } as never,);
  await insertActors(database, "u-owner", { id: "u-owner", user_id: "u-owner", owner_id: "u-owner", } as never,);
  await insertActors(database, "u-other", { id: "u-other", user_id: "u-other", owner_id: "u-other", } as never,);
  await insertChats(database, "Route Chat", "u-owner", { id: "chat-1", type: "group", mode: "group", } as never,);
  await insertChatParticipants(database, "chat-1", "u-owner", { role_in_chat: "owner", } as never,);
  await insertChatParticipants(database, "chat-1", "u-other", { role_in_chat: "member", } as never,);

  await insertMessages(database, "chat-1", "u-owner", MessageRole.User, "Route hello", {
    id: "u1",
    created_at: "2026-01-01 00:00:01",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  } as never,);

  await insertMessages(database, "chat-1", "u-owner", MessageRole.Assistant, "Route reply", {
    id: "a1",
    created_at: "2026-01-01 00:00:02",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  } as never,);

  await insertMessages(database, "chat-1", "u-owner", MessageRole.System, "Route system", {
    id: "sys-1",
    created_at: "2026-01-01 00:00:03",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  } as never,);

  await insertMessages(database, "chat-1", "u-owner", MessageRole.Assistant, "broken encrypted payload", {
    id: "enc-1",
    created_at: "2026-01-01 00:00:04",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
    content_encoding: ContentEncoding.Gzip,
  } as never,);
}

function makeApp(userId?: string,) {
  const app = new Elysia({ name: "test-dataset-export", },);
  if (userId !== undefined) {
    app.derive(() => ({ userId, userRole: null, }));
  }

  return app.use(datasetExportRoutes({ database, config: {} as never, }, "/api/v1",),);
}

function exportRequest(chatId = "chat-1", body: unknown = { format: "sft", },): Request {
  return new Request(`http://localhost/api/v1/chats/${chatId}/dataset-export`, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

describe("POST /api/v1/chats/:id/dataset-export", () => {
  test("owner gets deterministic manifest + JSONL without excluded content", async () => {
    await seedChat();
    const beforeRows = await database.selectFrom("messages",).select("id",).execute();
    const app = makeApp("u-owner",);

    const res = await app.handle(exportRequest(),);
    expect(res.status,).toBe(200,);
    const payload = await res.json() as {
      manifest: { version: number; format: string; chatId: string; rowCount: number; fingerprint: string };
      jsonl: string;
    };

    expect(payload.manifest.chatId,).toBe("chat-1",);
    expect(payload.manifest.rowCount,).toBe(1,);
    expect(payload.manifest.format,).toBe("sft",);
    expect(payload.jsonl,).toContain("Route hello",);
    expect(payload.jsonl,).toContain("Route reply",);
    expect(payload.jsonl,).not.toContain("Route system",);
    expect(payload.jsonl,).not.toContain(ENCRYPTED_PLACEHOLDER,);
    expect(payload.jsonl,).not.toContain("broken encrypted payload",);

    const rows = parseSftJsonl(payload.jsonl,);
    expect(validateDatasetExport(payload.manifest, rows,).rows,).toHaveLength(1,);

    const res2 = await app.handle(exportRequest(),);
    expect(res2.status,).toBe(200,);
    expect(await res2.json(),).toEqual(payload,);

    const afterRows = await database.selectFrom("messages",).select("id",).execute();
    expect(afterRows,).toEqual(beforeRows,);
  });

  test("denies non-owner members and missing chats", async () => {
    await seedChat();
    const app = makeApp("u-other",);

    const denied = await app.handle(exportRequest(),);
    expect(denied.status,).toBe(403,);

    const missing = await makeApp("u-owner",).handle(exportRequest("missing-chat",),);
    expect(missing.status,).toBe(404,);
  });

  test("rejects unauthenticated requests and non-sft formats", async () => {
    await seedChat();

    const unauth = await makeApp().handle(exportRequest(),);
    expect(unauth.status,).toBe(401,);

    const wrongFormat = await makeApp("u-owner",).handle(exportRequest("chat-1", { format: "dpo", },),);
    expect(wrongFormat.status,).toBe(422,);
  });

  test("accepts a bounded messageIds subset", async () => {
    await seedChat();
    const app = makeApp("u-owner",);

    const res = await app.handle(exportRequest("chat-1", { format: "sft", messageIds: ["u1", "a1",], },),);
    expect(res.status,).toBe(200,);
    const payload = await res.json() as { manifest: { rowCount: number }; jsonl: string };
    expect(payload.manifest.rowCount,).toBe(1,);
    expect(parseSftJsonl(payload.jsonl,)[0]?.source.messageIds,).toEqual(["u1", "a1",],);
  });
});
