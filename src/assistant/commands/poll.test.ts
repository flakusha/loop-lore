// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /poll slash command (TASK-poll-command-for-group-chat): creation, `|`
 * parsing, multi/single vote semantics, duplicate-vote dedup, close path and
 * the message rollback when the poll service rejects the draft.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";
import { getMessagePoll, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import { ChatParticipantRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import "./poll";
import { type CommandContext, getCommand, } from "./registry";

let dbHandle: TestDb;
let database: Kysely<DB>;

const OWNER = "poll-owner";
const VOTER = "poll-voter";
const CHAT = "chat-poll-cmd";
const config = {
  encryption: { compressThreshold: 1000, compressAlgorithm: "none", },
} as unknown as Config;

beforeAll(() => {
  createLogger({ level: "error", },);
},);

afterEach(() => {
  if (dbHandle?.sqlite) { dbHandle.sqlite.close(); }
},);

beforeEach(async () => {
  dbHandle = await createTestDb();
  database = dbHandle.db;

  for (const id of [OWNER, VOTER,]) {
    await insertUsers(database, id, "Poll User", { id, } as never,);
    await insertActors(database, id, { id, user_id: id, owner_id: id, } as never,);
  }

  await insertChats(database, "Poll Chat", OWNER, { id: CHAT, type: "group", mode: "group", } as never,);
  await insertChatParticipants(database, CHAT, OWNER, { role_in_chat: "owner", } as never,);
  await insertChatParticipants(database, CHAT, VOTER, { role_in_chat: "member", } as never,);
},);

function ctxFor(overrides?: Partial<CommandContext>,): CommandContext {
  return {
    chatId: CHAT,
    config,
    db: database,
    userId: OWNER,
    roleInChat: ChatParticipantRole.Owner,
    userRole: null,
    ...overrides,
  };
}

async function latestPollMessageId(): Promise<string> {
  const row = await database
    .selectFrom("messages",)
    .select("id",)
    .where("chat_id", "=", CHAT,)
    .orderBy("created_at", "desc",)
    .executeTakeFirstOrThrow();

  return row.id;
}

describe("/poll", () => {
  test("reports a missing database", async () => {
    const result = await getCommand("poll",)!([], ctxFor({ db: undefined, },),);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain("missing database",);
  });

  test("prints usage without arguments", async () => {
    const result = await getCommand("poll",)!([], ctxFor(),);
    expect(result.systemMessage,).toContain("Usage",);
  });

  test("creates the poll message and attaches the poll", async () => {
    const result = await getCommand("poll",)!(["Push forward?", "Yes", "No",], ctxFor(),);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toBeUndefined();

    const messageId = await latestPollMessageId();
    const message = await database
      .selectFrom("messages",)
      .select(["content", "content_plaintext", "role",],)
      .where("id", "=", messageId,)
      .executeTakeFirstOrThrow();

    expect(message.content,).toBe("Push forward?",);
    expect(message.content_plaintext,).toBe("Push forward?",);
    expect(message.role,).toBe("system",);

    // FTS trigger indexes content_plaintext only (migration 005).
    const fts = await sql<{ content: string }>`SELECT content FROM messages_fts WHERE messages_fts MATCH ${"forward"}`
      .execute(database,);

    expect(fts.rows.map((row,) => row.content),).toContain("Push forward?",);

    const poll = await database
      .selectFrom("message_polls",)
      .selectAll()
      .where("message_id", "=", messageId,)
      .executeTakeFirstOrThrow();

    expect(poll.question,).toBe("Push forward?",);
    expect(JSON.parse(poll.options,),).toEqual(["Yes", "No",],);
  });

  test("splits question and options on |", async () => {
    await getCommand("poll",)!(["Best class? | Warrior | Mage",], ctxFor(),);
    const poll = await database
      .selectFrom("message_polls",)
      .selectAll()
      .executeTakeFirstOrThrow();

    expect(poll.question,).toBe("Best class?",);
    expect(JSON.parse(poll.options,),).toEqual(["Warrior", "Mage",],);
  });

  test("multi-choice keeps a duplicate vote to one tally", async () => {
    await getCommand("poll",)!(["Pick", "A", "B", "--multi",], ctxFor(),);
    const messageId = await latestPollMessageId();

    for (let i = 0; i < 2; i++) {
      const result = await getCommand("poll",)!(["vote", messageId, "0",], ctxFor({ userId: VOTER, },),);
      expect(result.systemMessage,).toContain("Vote recorded",);
    }

    const poll = await getMessagePoll({ database, messageId, userId: VOTER, userRole: null, },);
    if (!poll.ok) { throw new Error(poll.error.message,); }
    expect(poll.poll.tallies.find((tally,) => tally.optionIdx === 0)?.count,).toBe(1,);
  });

  test("single-choice vote replaces the previous option", async () => {
    await getCommand("poll",)!(["Pick", "A", "B",], ctxFor(),);
    const messageId = await latestPollMessageId();

    await getCommand("poll",)!(["vote", messageId, "0",], ctxFor({ userId: VOTER, },),);
    await getCommand("poll",)!(["vote", messageId, "1",], ctxFor({ userId: VOTER, },),);

    const poll = await getMessagePoll({ database, messageId, userId: VOTER, userRole: null, },);
    if (!poll.ok) { throw new Error(poll.error.message,); }
    expect(poll.poll.viewerOptionIdxs,).toEqual([1,],);
  });

  test("close posts the results and rejects later votes", async () => {
    await getCommand("poll",)!(["Pick", "A", "B",], ctxFor(),);
    const messageId = await latestPollMessageId();
    await getCommand("poll",)!(["vote", messageId, "0",], ctxFor({ userId: VOTER, },),);

    const closed = await getCommand("poll",)!(["close", messageId,], ctxFor(),);
    expect(closed.systemMessage,).toContain("Poll closed",);
    expect(closed.systemMessage,).toContain("A",);

    const poll = await getMessagePoll({ database, messageId, userId: OWNER, userRole: null, },);
    if (!poll.ok) { throw new Error(poll.error.message,); }
    expect(poll.poll.closed,).toBe(true,);

    const rejected = await getCommand("poll",)!(["vote", messageId, "1",], ctxFor({ userId: VOTER, },),);
    expect(rejected.systemMessage,).toContain("Vote failed",);
  });

  test("votes on an unknown message fail cleanly", async () => {
    const result = await getCommand("poll",)!(["vote", "missing-message", "0",], ctxFor(),);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain("Vote failed",);
  });

  test("rolls back the message when the service rejects the draft", async () => {
    const before = await database.selectFrom("messages",).select("id",).execute();
    const elevenOptions = Array.from({ length: 11, }, (_, i,) => `opt${i}`,);

    const result = await getCommand("poll",)!(["Too many?", ...elevenOptions,], ctxFor(),);
    expect(result.systemMessage,).toContain("Poll failed",);

    const after = await database.selectFrom("messages",).select("id",).execute();
    expect(after.length,).toBe(before.length,);
  });
});
