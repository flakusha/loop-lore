// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt Lab golden (Pyre §2.1): one fixed multi-section fixture assembled
 * through the REAL `PromptAssembler`; the projection (section report,
 * messages, compression, lore scan trace) must match the committed fixture
 * `prompt-assembler-golden.fixture.json`, so prompt changes review as diffs.
 *
 * Determinism: fixed row ids, explicit token budget, and `randomFn` pinned
 * on `PromptParams` (threaded to lore activation_chance / rarity gates).
 * Regenerate the golden with:
 *   GOLDEN_WRITE=1 bun test src/assistant/prompt-assembler-golden.test.ts
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { writeFileSync, } from "node:fs";
import { MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import { LoreEntryStatus, LorePosition, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
  insertWorldLoreEntries,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { PromptAssembler, } from "./prompt-assembler";

const GOLDEN_USER = "golden-user";
const GOLDEN_ACTOR = "golden-actor";
const GOLDEN_CHAT = "golden-chat";

/** */
describe("PromptAssembler golden (Pyre Prompt Lab)", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());

    await insertUsers(db, GOLDEN_USER, "Golden User", { id: GOLDEN_USER, } as never,);
    await insertActors(db, "Golden Hero", {
      id: GOLDEN_ACTOR as never,
      user_id: GOLDEN_USER,
      system_prompt: "You are Golden Hero, keeper of the dawn gate.",
      description: "A keeper of the golden gate.",
      personality: "Patient and brave.",
      scenario: "The golden gate at dawn.",
    },);

    // Fixed world id also pins the events section ambient pick (seeded by world id).
    const worldId = await insertWorlds(db, GOLDEN_USER, "Golden World", { id: "golden-world", },);
    await insertChats(db, "Golden Chat", GOLDEN_USER, { id: GOLDEN_CHAT as never, world_id: worldId, },);
    await insertChatParticipants(db, GOLDEN_CHAT, GOLDEN_ACTOR,);

    const baseTime = Date.UTC(2026, 0, 1,);
    await insertMessages(db, GOLDEN_CHAT, GOLDEN_ACTOR, MessageRole.User, "The dragon guards the golden gate.", {
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
      created_at: new Date(baseTime,).toISOString(),
    },);

    await insertMessages(db, GOLDEN_CHAT, GOLDEN_ACTOR, MessageRole.Assistant, "I step toward the golden gate.", {
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
      created_at: new Date(baseTime + 60_000,).toISOString(),
    },);

    const loreBase = {
      enabled: LoreEntryStatus.Enabled,
      position: LorePosition.BeforeChar,
      cooldown_seconds: 0,
    };

    await insertWorldLoreEntries(db, worldId, "Golden gates are sealed at dawn.", {
      ...loreBase,
      id: "golden-constant",
      constant: 1,
    },);

    await insertWorldLoreEntries(db, worldId, "The golden dragon hoards dawnlight.", {
      ...loreBase,
      id: "golden-matched",
      selective: 1,
      keys: JSON.stringify(["dragon",],),
    },);

    await insertWorldLoreEntries(db, worldId, "Moon lore stays hidden.", {
      ...loreBase,
      id: "golden-nomatch",
      selective: 1,
      keys: JSON.stringify(["moon",],),
    },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  /**
   * Assemble the golden fixture and project to the JSON-stable golden shape
   * (no generated ids beyond the fixed lore ids, no timestamps).
   */
  async function assembleGolden(): Promise<unknown> {
    const assembled = await new PromptAssembler(db,).assemble({
      actorId: GOLDEN_ACTOR,
      chatId: GOLDEN_CHAT,
      modelId: "mock",
      tokenBudget: 8000,
      randomFn: () => 0,
    },);

    return JSON.parse(JSON.stringify({
      tokenCount: assembled.tokenCount,
      tokenBudget: assembled.tokenBudget,
      sections: assembled.sections.map((s,) => ({
        name: s.name,
        chars: s.chars,
        tokens: s.tokens,
        dropped: s.dropped,
      })),
      // dynamicContext stamps the wall clock; its format is fixed-width
      // (chars/tokens stable), so normalize the value to keep the golden
      // byte-stable across runs while still pinning the section shape.
      messages: assembled.messages.map((m,) => ({
        role: m.role,
        content: typeof m.content === "string"
          ? m.content.replace(/\[Current date: [^\]]+\]/, "[Current date: <normalized>]",)
          : m.content,
      })),
      compression: assembled.compression ?? null,
      loreTrace: assembled.loreTrace ?? [],
    },),);
  }

  test("matches the committed golden snapshot", async () => {
    const projection = await assembleGolden();
    const fixtureFile = new URL("./prompt-assembler-golden.fixture.json", import.meta.url,);
    if (process.env.GOLDEN_WRITE) {
      writeFileSync(fixtureFile, `${JSON.stringify(projection, null, 2,)}\n`,);
      return;
    }

    const golden = await Bun.file(fixtureFile,).json();
    expect(projection,).toEqual(golden,);
  });

  test("is deterministic: a second assembly is byte-identical", async () => {
    expect(await assembleGolden(),).toEqual(await assembleGolden(),);
  });
});
