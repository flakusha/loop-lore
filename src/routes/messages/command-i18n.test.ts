// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Write-time translation at the dispatch seam: a keyed system message is
 * persisted and answered in the requester's locale, a plain string passes
 * through, and a pipe chain translates each stage while `{{pipe}}` keeps
 * carrying the English stage text.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { sys, } from "../../assistant/commands/i18n/system-message";
import { __unregisterCommandForTests, registerCommand, } from "../../assistant/commands/registry";
import type { CommandResult, } from "../../assistant/commands/registry";
import type { Config, } from "../../config/schema";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createI18nContext, } from "../../middleware/i18n";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { dispatchCommand, } from "./command";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

const config = {
  encryption: { compressThreshold: 1000, compressAlgorithm: "none", },
} as unknown as Config;

const de = createI18nContext("de",).t;
const KEYED = "i18n-keyed-probe";
const PLAIN = "i18n-plain-probe";
const ECHO = "i18n-echo-probe";

async function setup(prefix: string,): Promise<{ db: Kysely<DB>; chatId: string; userId: string }> {
  const { db, } = await createTestDb();
  const userId = `user-${prefix}`;
  const chatId = `chat-${prefix}`;
  await insertUsers(db, userId, prefix, { id: userId, },);
  await insertActors(db, prefix, {
    id: userId,
    actor_type: "user",
    user_id: userId,
    owner_id: userId,
  },);

  await insertChats(db, prefix, userId, { id: chatId, },);
  return { db, chatId, userId, };
}

/** The newest system row's content for a chat. */
async function systemRow(db: Kysely<DB>, chatId: string,): Promise<string> {
  const row = await db
    .selectFrom("messages",)
    .select("content",)
    .where("chat_id", "=", chatId,)
    .where("role", "=", MessageRole.System as never,)
    .orderBy("created_at", "desc",)
    .executeTakeFirst();

  return row?.content ?? "";
}

async function envelope(outcome: Awaited<ReturnType<typeof dispatchCommand>>,): Promise<Record<string, unknown>> {
  if (!outcome.handled) { throw new Error("command must be handled",); }
  return await outcome.response.json() as Record<string, unknown>;
}

describe("dispatchCommand write-time translation", () => {
  afterAll(() => {
    for (const name of [KEYED, PLAIN, ECHO,]) { __unregisterCommandForTests(name,); }
  },);

  it("persists and answers a keyed message in the requester's locale", async () => {
    let english: string | undefined;
    registerCommand(KEYED, (): CommandResult => {
      const result = sys("assistant.dispatch.noResult", { command: KEYED, },);
      english = result.systemMessage;
      return result;
    }, { capabilities: ["read-chat",], },);

    const { db, chatId, userId, } = await setup("i18n-keyed",);
    const body = await envelope(await dispatchCommand(db, config, userId, chatId, `/${KEYED}`, { t: de, },),);

    // The handler contract stays English; the row and the envelope are German.
    expect(english,).toBe("`/i18n-keyed-probe` produced no result.",);
    const expected = "`/i18n-keyed-probe` hat kein Ergebnis geliefert.";
    expect(await systemRow(db, chatId,),).toBe(expected,);
    expect(body.systemMessage,).toBe(expected,);
  });

  it("keeps English when the caller carries no translator", async () => {
    registerCommand(KEYED, (): CommandResult => sys("assistant.dispatch.noResult", { command: KEYED, },), {
      capabilities: ["read-chat",],
    },);

    const { db, chatId, userId, } = await setup("i18n-en",);
    const body = await envelope(await dispatchCommand(db, config, userId, chatId, `/${KEYED}`,),);

    expect(await systemRow(db, chatId,),).toBe("`/i18n-keyed-probe` produced no result.",);
    expect(body.systemMessage,).toBe("`/i18n-keyed-probe` produced no result.",);
  });

  it("passes a plain-string message through untranslated", async () => {
    registerCommand(PLAIN, (): CommandResult => ({ handled: true, systemMessage: "Plain plugin text", }), {
      capabilities: ["read-chat",],
    },);

    const { db, chatId, userId, } = await setup("i18n-plain",);
    const body = await envelope(await dispatchCommand(db, config, userId, chatId, `/${PLAIN}`, { t: de, },),);

    expect(await systemRow(db, chatId,),).toBe("Plain plugin text",);
    expect(body.systemMessage,).toBe("Plain plugin text",);
  });

  it("translates each pipe stage while {{pipe}} carries the English stage text", async () => {
    registerCommand(KEYED, (): CommandResult => sys("assistant.pipe.emptyStage", { stage: 1, },), {
      capabilities: ["read-chat",],
    },);

    let received: string[] = [];
    registerCommand(ECHO, (args,): CommandResult => {
      received = args;
      return { handled: true, systemMessage: `**got:** ${args.join(" ",)}`, };
    }, { capabilities: ["read-chat",], },);

    const { db, chatId, userId, } = await setup("i18n-pipe",);
    const body = await envelope(
      await dispatchCommand(db, config, userId, chatId, `/${KEYED} | /${ECHO} {{pipe}}`, { t: de, },),
    );

    // Stage 1 is persisted in German, stage 2 (a plain string) verbatim, and
    // the pipe hand-off between them was the English stage-1 text.
    const joined = "**Pipe fehlgeschlagen:** Stufe 1 ist leer.\n\n---\n\n**got:** **Pipe failed:** stage 1 is empty.";
    expect(await systemRow(db, chatId,),).toBe(joined,);
    expect(body.systemMessage,).toBe(joined,);
    expect(received.join(" ",),).toBe("**Pipe failed:** stage 1 is empty.",);
  });
});
