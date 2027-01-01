// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ContentEncoding, MessageContentType, MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../test-utils/insert-helpers";
import { validateDatasetExport, } from "./build";
import { exportChatDataset, } from "./export-chat";
import { ENCRYPTED_PLACEHOLDER, parseSftJsonl, } from "./types";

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
  await insertChats(database, "Dataset Chat", "u-owner", { id: "chat-1", type: "group", mode: "group", } as never,);
  await insertChatParticipants(database, "chat-1", "u-owner", { role_in_chat: "owner", } as never,);
  await insertChatParticipants(database, "chat-1", "u-other", { role_in_chat: "member", } as never,);
}

async function seedMessage(
  role: string,
  content: string,
  opts: {
    id: string;
    created_at: string;
    status?: string;
    visibility?: string;
    content_type?: string;
    content_encoding?: string;
  },
): Promise<void> {
  const insertOpts: Record<string, unknown> = { id: opts.id, created_at: opts.created_at, };
  if (opts.status !== undefined) { insertOpts["status"] = opts.status; }
  if (opts.visibility !== undefined) { insertOpts["visibility"] = opts.visibility; }
  if (opts.content_type !== undefined) { insertOpts["content_type"] = opts.content_type; }
  if (opts.content_encoding !== undefined) { insertOpts["content_encoding"] = opts.content_encoding; }
  await insertMessages(database, "chat-1", "u-owner", role as never, content, insertOpts as never,);
}

async function seedMessages(): Promise<void> {
  await seedMessage(MessageRole.System, "system prompt", {
    id: "sys-1",
    created_at: "2026-01-01 00:00:00",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  },);

  await seedMessage(MessageRole.User, "Hello", {
    id: "u1",
    created_at: "2026-01-01 00:00:01",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  },);

  await seedMessage(MessageRole.Assistant, "Hi there", {
    id: "a1",
    created_at: "2026-01-01 00:00:02",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  },);

  await seedMessage(MessageRole.Assistant, "tool output", {
    id: "tool-1",
    created_at: "2026-01-01 00:00:03",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
    content_type: MessageContentType.ToolResult,
  },);

  await seedMessage(MessageRole.User, "Hidden question", {
    id: "hidden-u",
    created_at: "2026-01-01 00:00:04",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.HiddenByUser,
  },);

  await seedMessage(MessageRole.Assistant, "Hidden answer", {
    id: "hidden-a",
    created_at: "2026-01-01 00:00:05",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.HiddenByModerator,
  },);

  await seedMessage(MessageRole.User, "Unconfirmed question", {
    id: "pending-u",
    created_at: "2026-01-01 00:00:06",
    status: MessageStatus.Sending,
    visibility: MessageVisibility.Visible,
  },);

  await seedMessage(MessageRole.Assistant, "encrypted payload", {
    id: "enc-a",
    created_at: "2026-01-01 00:00:07",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
    content_encoding: ContentEncoding.Gzip,
  },);

  await seedMessage(MessageRole.User, "Second question", {
    id: "u2",
    created_at: "2026-01-01 00:00:08",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  },);

  await seedMessage(MessageRole.Character, "Character reply", {
    id: "c2",
    created_at: "2026-01-01 00:00:09",
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
  },);
}

async function tableCounts(): Promise<{ messages: number; chats: number; participants: number }> {
  const [messages, chats, participants,] = await Promise.all([
    database.selectFrom("messages",).select((eb,) => eb.fn.countAll<number>().as("n",)).executeTakeFirstOrThrow(),
    database.selectFrom("chats",).select((eb,) => eb.fn.countAll<number>().as("n",)).executeTakeFirstOrThrow(),
    database.selectFrom("chat_participants",).select((eb,) => eb.fn.countAll<number>().as("n",))
      .executeTakeFirstOrThrow(),
  ],);

  return { messages: Number(messages.n,), chats: Number(chats.n,), participants: Number(participants.n,), };
}

describe("exportChatDataset", () => {
  test("builds deterministic SFT rows from owner request and excludes hidden/non-confirmed/internal/encrypted rows", async () => {
    await seedChat();
    await seedMessages();
    const before = await tableCounts();

    const first = await exportChatDataset(database, "chat-1", "u-owner", null,);
    const second = await exportChatDataset(database, "chat-1", "u-owner", null,);

    expect(first.ok,).toBe(true,);
    expect(second.ok,).toBe(true,);
    if (!first.ok || !second.ok) { throw new Error("expected ok result",); }

    expect(second.dataset.manifest,).toEqual(first.dataset.manifest,);
    expect(second.dataset.jsonl,).toBe(first.dataset.jsonl,);
    expect(first.dataset.manifest.rowCount,).toBe(2,);
    expect(first.dataset.rows,).toHaveLength(2,);
    expect(first.dataset.rows.map((row,) => row.messages),).toEqual([
      [
        { role: "user", content: "Hello", },
        { role: "assistant", content: "Hi there", },
      ],
      [
        { role: "user", content: "Second question", },
        { role: "assistant", content: "Character reply", },
      ],
    ],);

    const parsed = parseSftJsonl(first.dataset.jsonl,);
    expect(parsed,).toEqual(first.dataset.rows,);
    expect(validateDatasetExport(first.dataset.manifest, parsed,).manifest.fingerprint,).toBe(
      first.dataset.manifest.fingerprint,
    );

    expect(first.dataset.jsonl,).not.toContain("system prompt",);
    expect(first.dataset.jsonl,).not.toContain("tool output",);
    expect(first.dataset.jsonl,).not.toContain("Hidden",);
    expect(first.dataset.jsonl,).not.toContain("Unconfirmed",);
    expect(first.dataset.jsonl,).not.toContain(ENCRYPTED_PLACEHOLDER,);
    expect(first.dataset.jsonl,).not.toContain("encrypted payload",);

    expect(await tableCounts(),).toEqual(before,);
  });

  test("denies non-owner members and missing chats", async () => {
    await seedChat();
    await seedMessages();

    const denied = await exportChatDataset(database, "chat-1", "u-other", null,);
    expect(denied.ok,).toBe(false,);
    if (denied.ok) { throw new Error("expected denial",); }
    expect(denied.error.code,).toBe("forbidden",);

    const missing = await exportChatDataset(database, "missing-chat", "u-owner", null,);
    expect(missing.ok,).toBe(false,);
    if (missing.ok) { throw new Error("expected not_found",); }
    expect(missing.error.code,).toBe("not_found",);
  });

  test("supports a bounded messageIds subset without changing rows outside it", async () => {
    await seedChat();
    await seedMessages();

    const result = await exportChatDataset(database, "chat-1", "u-owner", null, undefined, {
      messageIds: ["u2", "c2",],
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error("expected ok result",); }
    expect(result.dataset.rows,).toHaveLength(1,);
    expect(result.dataset.rows[0]?.source.messageIds,).toEqual(["u2", "c2",],);
  });
});
