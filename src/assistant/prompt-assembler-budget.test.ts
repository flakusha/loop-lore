// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt assembly budget on a MEASURED long-context fixture (1.0.0 THEME 4 AC5).
 *
 * The per-section budget math is covered by budgets.test.ts / lore.test.ts /
 * memories.test.ts. This suite measures the REAL assembly path
 * (`PromptAssembler.assemble`) with the production token counter
 * (`defaultTokenCount`) on a deliberately oversized fixture:
 *
 *   - a world with `prompt_budget_ratio = 2` (context-share scaling),
 *   - a lorebook and a memory store far beyond the resolved section budgets,
 *   - a long message history,
 *
 * and asserts (a) each budgeted section's emitted content fits its resolved
 * budget, (b) the assembled prompt fits the total token budget, and (c) the
 * raw candidate input is many times the budget, so the fixture cannot
 * silently shrink into a trivial case.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { estimateTokens, } from "../chat/token-utils";
import { createConfigSchema, } from "../config/schema-class";
import { effectivePromptBudget, PromptSection, } from "../config/sections/prompt";
import { MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import { LoreEntryStatus, LorePosition, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
  insertWorldLoreEntries,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { PromptAssembler, } from "./prompt-assembler";
import { resolveSectionBudget, worldBudgetRatio, } from "./prompt/budgets";
import type { AssembleContext, PromptParams, } from "./prompt/types";

const LORE_CAP = 1024;
const MEMORY_CAP = 1024;
const WORLD_RATIO = 2;
/** Effective per-section budget: clamp(1024 * 2) = 2048. */
const SECTION_BUDGET = effectivePromptBudget(LORE_CAP, WORLD_RATIO,);
/** Total budget generous enough that lore + memories survive the drop pass. */
const GENEROUS_TOTAL_BUDGET = 20_000;
/** Total budget smaller than the history alone (reveals total-budget holes). */
const TIGHT_TOTAL_BUDGET = 8_000;

/** ~200 tokens each (800 chars / 4). */
const CONSTANT_LORE_CHARS = 800;
/** ~500 tokens each. */
const SELECTIVE_LORE_CHARS = 2_000;
/** ~700 tokens each. */
const MEMORY_CHARS = 2_800;
/** ~100 tokens each. */
const MESSAGE_CHARS = 400;

const CONSTANT_LORE_ENTRIES = 3;
const SELECTIVE_LORE_ENTRIES = 150;
const MEMORY_ENTRIES = 20;
const HISTORY_MESSAGES = 120;

const SHARED_KEY = "dragon";

describe("prompt assembly budget on a measured long-context fixture", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let userId: string;
  let actorId: string;
  let chatId: string;
  let worldId: string;
  let config: PromptParams["config"];

  /** Deterministic injection: roll 0 passes both probability gates. */
  function withZeroRandom<T,>(fn: () => Promise<T>,): Promise<T> {
    const original = Math.random;
    Math.random = () => 0;
    return fn().finally(() => {
      Math.random = original;
    },);
  }

  async function assembleWith(tokenBudget: number,) {
    return withZeroRandom(() =>
      new PromptAssembler(db,).assemble({
        actorId,
        chatId,
        modelId: "mock",
        tokenBudget,
        config,
        selectiveKeys: [SHARED_KEY,],
      },)
    );
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());

    userId = crypto.randomUUID();
    actorId = crypto.randomUUID();
    chatId = crypto.randomUUID();

    await insertUsers(db, "budget-gm", "Budget GM", { id: userId, } as never,);
    await insertActors(db, "Budget Hero", { id: actorId, user_id: userId, } as never,);
    worldId = await insertWorlds(db, userId, "Measured World", {
      prompt_budget_ratio: WORLD_RATIO,
    },);

    await insertChats(db, "Measured chat", userId, {
      id: chatId,
      world_id: worldId,
      mode: "story",
    } as never,);

    await insertChatParticipants(db, chatId, actorId,);

    // ── Lorebook: a few always-on constants + a large selective pool ──
    for (let i = 0; i < CONSTANT_LORE_ENTRIES; i++) {
      await insertWorldLoreEntries(db, worldId, `CONSTANT-${i}-${"c".repeat(CONSTANT_LORE_CHARS,)}`, {
        enabled: LoreEntryStatus.Enabled,
        constant: 1,
        selective: 0,
        position: LorePosition.BeforeChar,
        cooldown_seconds: 0,
        priority: 10,
      },);
    }

    for (let i = 0; i < SELECTIVE_LORE_ENTRIES; i++) {
      await insertWorldLoreEntries(db, worldId, `LORE-${i}-${"l".repeat(SELECTIVE_LORE_CHARS,)}`, {
        enabled: LoreEntryStatus.Enabled,
        constant: 0,
        selective: 1,
        keys: SHARED_KEY,
        position: LorePosition.BeforeChar,
        cooldown_seconds: 0,
        priority: i,
      },);
    }

    // ── Memory store: far beyond the resolved memory budget ──
    for (let i = 0; i < MEMORY_ENTRIES; i++) {
      await insertActorMemories(db, actorId, `MEM-${i}-${"m".repeat(MEMORY_CHARS,)}`, {
        scope: "character",
        privacy: "public",
        importance: 1 - i / (MEMORY_ENTRIES * 2),
        confidence: 1,
      },);
    }

    // ── Long message history ──
    const base = Date.UTC(2026, 0, 1,);
    for (let i = 0; i < HISTORY_MESSAGES; i++) {
      await insertMessages(
        db,
        chatId,
        actorId,
        i % 2 === 0 ? MessageRole.User : MessageRole.Assistant,
        `turn-${i.toString().padStart(3, "0",)} ${"h".repeat(MESSAGE_CHARS,)}`,
        {
          status: MessageStatus.Confirmed,
          visibility: MessageVisibility.Visible,
          created_at: new Date(base + i * 60_000,).toISOString(),
        },
      );
    }

    config = {
      ...structuredClone(createConfigSchema().defaults,),
      prompt: new PromptSection({ loreTokenBudget: LORE_CAP, memoryTokenBudget: MEMORY_CAP, },),
    } as PromptParams["config"];
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("per-section budgets and the total budget hold on a measured long-context fixture", async () => {
    const budgetCtx = {
      db,
      chat: { id: chatId, mode: "story", world_id: worldId, current_location_id: null, },
      config,
    } as Pick<AssembleContext, "db" | "chat" | "config">;

    expect(await worldBudgetRatio(db, worldId,),).toBe(WORLD_RATIO,);
    const loreBudget = await resolveSectionBudget(budgetCtx, "lore",);
    const memoryBudget = await resolveSectionBudget(budgetCtx, "memory",);
    expect(loreBudget,).toBe(SECTION_BUDGET,);
    expect(memoryBudget,).toBe(SECTION_BUDGET,);

    const assembled = await assembleWith(GENEROUS_TOTAL_BUDGET,);

    // (b) total: the assembled prompt fits the declared total budget.
    expect(assembled.tokenBudget,).toBe(GENEROUS_TOTAL_BUDGET,);
    expect(assembled.tokenCount,).toBeLessThanOrEqual(GENEROUS_TOTAL_BUDGET,);

    // (a) each budgeted section's emitted content fits its resolved budget.
    // Sections can emit several messages, so aggregate their reports.
    const emitted = (name: string,) =>
      assembled.sections.filter((s,) => s.name === name && !s.dropped).reduce((sum, s,) => sum + s.tokens, 0,);

    expect(assembled.sections.some((s,) => s.name === "lore" && s.dropped),).toBe(false,);
    expect(assembled.sections.some((s,) => s.name === "memories" && s.dropped),).toBe(false,);
    expect(emitted("lore",),).toBeGreaterThan(0,);
    expect(emitted("memories",),).toBeGreaterThan(0,);
    expect(emitted("lore",),).toBeLessThanOrEqual(loreBudget,);
    expect(emitted("memories",),).toBeLessThanOrEqual(memoryBudget,);

    // (c) the fixture is genuinely long-context: raw candidates dwarf the budget.
    const loreRows = await db.selectFrom("world_lore_entries",).select(["content",],).where("world_id", "=", worldId,)
      .execute();

    const memoryRows = await db.selectFrom("actor_memories",).select(["content",],).where("actor_id", "=", actorId,)
      .execute();

    const messageRows = await db.selectFrom("messages",).select(["content",],).where("chat_id", "=", chatId,).execute();
    const rawLore = loreRows.reduce((sum, r,) => sum + estimateTokens(r.content,), 0,);
    const rawMemory = memoryRows.reduce((sum, r,) => sum + estimateTokens(r.content,), 0,);
    const rawHistory = messageRows.reduce((sum, r,) => sum + estimateTokens(r.content,), 0,);
    const rawTotal = rawLore + rawMemory + rawHistory;

    expect(rawLore,).toBeGreaterThanOrEqual(10 * loreBudget,);
    expect(rawMemory,).toBeGreaterThanOrEqual(5 * memoryBudget,);
    expect(rawTotal,).toBeGreaterThanOrEqual(4 * GENEROUS_TOTAL_BUDGET,);
  });

  test("total assembly budget holds when the history alone would overflow it", async () => {
    const assembled = await assembleWith(TIGHT_TOTAL_BUDGET,);

    expect(assembled.tokenBudget,).toBe(TIGHT_TOTAL_BUDGET,);
    expect(assembled.tokenCount,).toBeLessThanOrEqual(TIGHT_TOTAL_BUDGET,);

    const historyRows = await db.selectFrom("messages",).select(["content",],).where("chat_id", "=", chatId,).execute();
    const rawHistory = historyRows.reduce((sum, r,) => sum + estimateTokens(r.content,), 0,);
    // The history alone is larger than the total budget (the overflow case).
    expect(rawHistory,).toBeGreaterThan(TIGHT_TOTAL_BUDGET,);

    const emittedHistory = assembled.sections
      .filter((s,) => s.name === "chatHistory" && !s.dropped)
      .reduce((sum, s,) => sum + s.tokens, 0,);

    expect(emittedHistory,).toBeGreaterThan(0,);
    expect(emittedHistory,).toBeLessThanOrEqual(TIGHT_TOTAL_BUDGET,);
    // The newest turns survive; the oldest were trimmed to hold the budget.
    expect(assembled.messages.some((m,) => m.content.startsWith("turn-119",)),).toBe(true,);
    expect(assembled.messages.some((m,) => m.content.startsWith("turn-000",)),).toBe(false,);

    // compression.droppedSections stays in lockstep with sections: the drop
    // pass (lossy lore/memories) plus the history trim, order-insensitively.
    const droppedNames = assembled.sections.filter((sec,) => sec.dropped).map((sec,) => sec.name).sort();
    expect(droppedNames.filter((name,) => name === "chatHistory").length,).toBeGreaterThan(0,);
    expect([...(assembled.compression?.droppedSections ?? []),].sort(),).toEqual(droppedNames,);
  });

  test("an oversized newest message is dropped whole, never partially cut", async () => {
    const oversizedWorld = await insertWorlds(db, userId, "Oversized World",);
    const oversizedChat = await insertChats(db, "Oversized chat", userId, {
      world_id: oversizedWorld,
      mode: "story",
    } as never,);

    await insertChatParticipants(db, oversizedChat, actorId,);

    const base = Date.UTC(2026, 1, 1,);
    await insertMessages(db, oversizedChat, actorId, MessageRole.User, "OLDEST turn", {
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
      created_at: new Date(base,).toISOString(),
    },);

    await insertMessages(db, oversizedChat, actorId, MessageRole.Assistant, `NEWEST ${"n".repeat(20_000,)}`, {
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
      created_at: new Date(base + 60_000,).toISOString(),
    },);

    const budget = 2_000;
    const assembled = await withZeroRandom(() =>
      new PromptAssembler(db,).assemble({
        actorId,
        chatId: oversizedChat,
        modelId: "mock",
        tokenBudget: budget,
        config,
      },)
    );

    expect(assembled.tokenCount,).toBeLessThanOrEqual(budget,);
    // No turn survives, and nothing is partially cut (operator decision A):
    // the newest turn is dropped whole, so history may be empty.
    expect(assembled.messages.some((m,) => m.content.startsWith("OLDEST",)),).toBe(false,);
    expect(assembled.messages.some((m,) => m.content.includes("NEWEST",)),).toBe(false,);
    expect(assembled.messages.some((m,) => m.content.startsWith("…[truncated]",)),).toBe(false,);

    const historySections = assembled.sections.filter((s,) => s.name === "chatHistory");
    expect(historySections.length,).toBeGreaterThan(0,);
    expect(historySections.every((s,) => s.dropped),).toBe(true,);
    expect(assembled.compression?.droppedSections,).toContain("chatHistory",);

    const emitted = assembled.sections.filter((s,) => !s.dropped).reduce((sum, s,) => sum + s.tokens, 0,);
    expect(emitted,).toBe(assembled.tokenCount,);
  });

  test("compression.overBudgetTokens reports rank-0 excess, absent under budget", async () => {
    // A budget the rank-0 system section alone overflows: nothing more can
    // drop, so the assembly must finish over budget and report the excess.
    const over = await assembleWith(10,);

    expect(over.tokenCount,).toBeGreaterThan(over.tokenBudget,);
    expect(over.compression?.overBudgetTokens,).toBe(over.tokenCount - over.tokenBudget,);
    expect(over.compression?.overBudgetTokens,).toBeGreaterThan(0,);

    const under = await assembleWith(GENEROUS_TOTAL_BUDGET,);
    expect(under.tokenCount,).toBeLessThanOrEqual(GENEROUS_TOTAL_BUDGET,);
    expect(under.compression?.overBudgetTokens,).toBeUndefined();
  });
});
