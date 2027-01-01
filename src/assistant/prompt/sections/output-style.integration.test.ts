// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * End-to-end binding proof: a chat with `chats.output_style_preset` set (via
 * the same column the PUT settings route writes) yields an assembled
 * `<output_style>` system message; a chat with `null` yields none — existing
 * prompts stay unchanged.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, } from "../../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../../test-utils/insert-helpers";
import { uid, } from "../../../utils";
import { PromptAssembler, } from "../../prompt-assembler";

describe("output style binds to context construction", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let userId: string;
  let actorId: string;
  let chatId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    userId = uid();
    actorId = uid();
    chatId = uid();
    await insertUsers(db, "style-tester", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "Style chat", userId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, actorId,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  const collect = async (): Promise<string | undefined> => {
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId, modelId: "mock", userId, },);
    return assembled.messages
      .filter((m,) => typeof m.content === "string")
      .map((m,) => String(m.content,))
      .find((c,) => c.includes("<output_style>",));
  };

  const setStyleConfig = async (
    preset: string | null,
    gmConfig: Record<string, unknown> | null,
  ): Promise<void> => {
    await db.updateTable("chats",)
      .set({
        output_style_preset: preset,
        gm_config: gmConfig ? JSON.stringify(gmConfig,) : null,
      },)
      .where("id", "=", chatId,)
      .execute();
  };

  test("null output_style_preset → no <output_style> message (existing prompts unchanged)", async () => {
    await setStyleConfig(null, null,);
    expect(await collect(),).toBeUndefined();
  });

  test("noir preset → XML-wrapped system message with noir directive", async () => {
    await setStyleConfig("noir", null,);
    const content = await collect();
    expect(content,).toContain("<output_style>",);
    expect(content,).toContain("</output_style>",);
    expect(content,).toContain("hard-boiled cynicism",);
  });

  test("unset pov/verbosity keys keep the exact current </output_style> directive", async () => {
    await setStyleConfig(null, { outputStyle: { preset: "noir", }, },);
    expect(await collect(),).toBe(
      "<output_style>\nAdopt the following writing style. Moderately favor it in every reply:\nWrite in a noir register: hard-boiled cynicism, terse sentences, moral ambiguity, and rain-slick fatalism.\n</output_style>",
    );
  });

  test("pov valve directive reaches the assembled messages", async () => {
    await setStyleConfig(null, { outputStyle: { pov: "first", }, },);
    const content = await collect();
    expect(content,).toContain("<output_style>",);
    expect(content,).toContain("first person",);
  });

  test("verbosity valve directive reaches the assembled messages", async () => {
    await setStyleConfig(null, { outputStyle: { verbosity: "terse", }, },);
    const content = await collect();
    expect(content,).toContain("<output_style>",);
    expect(content,).toContain("Keep the prose terse",);
  });

  test("unknown pov/verbosity values emit no directive", async () => {
    await setStyleConfig(null, { outputStyle: { pov: "sideways", verbosity: "epic", }, },);
    expect(await collect(),).toBeUndefined();
  });
});
