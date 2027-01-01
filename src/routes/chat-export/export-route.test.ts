// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { type Kysely, } from "kysely";
import { MessageRole, MessageStatus, MessageVisibility, } from "../../db/enums";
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
import { exportChatRoute, } from "./export-route";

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

async function seedChatWithMessage(content: string,): Promise<string> {
  await insertUsers(database, "u-owner", "Owner", { id: "u-owner", } as never,);
  await insertActors(database, "u-owner", {
    id: "u-owner",
    user_id: "u-owner",
    owner_id: "u-owner",
  } as never,);

  await insertChats(database, "Test Chat", "u-owner", {
    id: "chat-1",
    type: "group",
    mode: "group",
  } as never,);

  await insertChatParticipants(database, "chat-1", "u-owner", {
    role_in_chat: "owner",
  } as never,);

  await insertMessages(database, "chat-1", "u-owner", MessageRole.User, content, {
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  } as never,);

  return "chat-1";
}

function makeApp(
  config: {
    generation?: { regexTransforms?: { name?: string; pattern: string; replacement: string; enabled?: boolean }[] };
  },
) {
  const app = new Elysia({ name: "test-export", },);
  app.derive(() => ({ userId: "u-owner", userRole: null, }));
  return app.use(exportChatRoute({ database, config: config as never, }, "/api",),);
}

describe("exportChatRoute - regex transforms at render time", () => {
  test("applies regexTransforms to exported content", async () => {
    await seedChatWithMessage("Hello SECRET world",);
    const app = makeApp({
      generation: { regexTransforms: [{ name: "t1", pattern: "SECRET", replacement: "PUBLIC", enabled: true, },], },
    },);

    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=markdown",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("Hello PUBLIC world",);
    expect(body,).not.toContain("SECRET",);
  });

  test("uses empty transform list when config.generation is missing", async () => {
    await seedChatWithMessage("untouched SECRET",);
    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=markdown",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("untouched SECRET",);
  });

  test("rejects unauthenticated requests", async () => {
    const app = new Elysia({ name: "test-export-auth", },).use(
      exportChatRoute({ database, config: {} as never, }, "/api",),
    );

    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export",),);
    expect(res.status,).toBe(401,);
  });

  test("exports JSON when format=json", async () => {
    await seedChatWithMessage("hello-json",);
    await database.updateTable("chats",).set({ author_note: "Stay in character", },)
      .where("id", "=", "chat-1",).execute();

    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=json",),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("application/json",);
    const body = await res.json() as { chat: { author_note: string | null }; messages: { content: string }[] };
    expect(body.messages.map((m,) => m.content),).toContain("hello-json",);
    expect(body.chat.author_note,).toBe("Stay in character",);
  });

  test("exports HTML when format=html", async () => {
    await seedChatWithMessage("hi",);
    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=html",),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("text/html",);
  });

  test("exports plain text when format=text", async () => {
    await seedChatWithMessage("hi",);
    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=text",),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("text/plain",);
  });

  test("exports JSONL when format=jsonl", async () => {
    await seedChatWithMessage("hello-jsonl",);
    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=jsonl",),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("ndjson",);
    expect(res.headers.get("content-disposition",),).toContain(".jsonl",);
    const lines = (await res.text()).trimEnd().split("\n",);
    expect(lines,).toHaveLength(1,);
    const line = JSON.parse(lines[0]!,) as {
      id: string;
      role: string;
      name: string;
      content: string;
      timestamp: string;
      status: string;
    };

    expect(line.content,).toBe("hello-jsonl",);
    expect(line.role,).toBe(MessageRole.User,);
    expect(line.name,).toBeTruthy();
    expect(line.status,).toBe("confirmed",);
    expect(line.id,).toBeTruthy();
    expect(line.timestamp,).toMatch(/^\d{4}-\d{2}-\d{2}T/,);
  });

  test("JSONL keeps one object per message when content contains newlines", async () => {
    await seedChatWithMessage("first\nsecond",);
    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=jsonl",),);
    const lines = (await res.text()).trimEnd().split("\n",);
    expect(lines,).toHaveLength(1,);
    const line = JSON.parse(lines[0]!,) as { content: string };
    expect(line.content,).toBe("first\nsecond",);
  });

  test("includes stored attachments in the JSON export only", async () => {
    await seedChatWithMessage("with attachment",);
    const stored = [{ assetId: "a1", order: 0, caption: "map", label: "image", },];
    await database.updateTable("messages",).set({ attachments: JSON.stringify(stored,), },)
      .where("chat_id", "=", "chat-1",).execute();

    const app = makeApp({},);

    const jsonRes = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=json",),);
    const json = await jsonRes.json() as { messages: { attachments?: unknown }[] };
    expect(json.messages[0]!.attachments,).toEqual(stored,);

    const mdRes = await app.handle(new Request("http://localhost/api/chats/chat-1/export?format=markdown",),);
    expect(await mdRes.text(),).not.toContain("a1",);
  });

  test("defaults to markdown when no format query parameter is given", async () => {
    await seedChatWithMessage("default-markdown",);
    const app = makeApp({},);
    const res = await app.handle(new Request("http://localhost/api/chats/chat-1/export",),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("text/markdown",);
    expect(res.headers.get("content-disposition",),).toContain(".md",);
    expect(await res.text(),).toContain("default-markdown",);
  });

  test("Accept parity: explicit application/json without format yields JSON; wildcard keeps markdown", async () => {
    await seedChatWithMessage("accept-parity",);
    const app = makeApp({},);

    const jsonRes = await app.handle(
      new Request("http://localhost/api/chats/chat-1/export", { headers: { Accept: "application/json", }, },),
    );

    expect(jsonRes.headers.get("content-type",),).toContain("application/json",);

    const wildcardRes = await app.handle(
      new Request("http://localhost/api/chats/chat-1/export", { headers: { Accept: "*/*", }, },),
    );

    expect(wildcardRes.headers.get("content-type",),).toContain("text/markdown",);
  });

  test("Accept parity: explicit text/html without format yields the HTML export", async () => {
    await seedChatWithMessage("html-parity <script>alert(1)</script>",);
    const app = makeApp({},);

    const res = await app.handle(
      new Request("http://localhost/api/chats/chat-1/export", { headers: { Accept: "text/html", }, },),
    );

    expect(res.headers.get("content-type",),).toContain("text/html",);
    expect(res.headers.get("vary",),).toBe("Accept",);
    const body = await res.text();

    expect(body,).toContain("<!DOCTYPE html>",);
    expect(body,).not.toContain("<script>alert(1)</script>",);
  });
});
