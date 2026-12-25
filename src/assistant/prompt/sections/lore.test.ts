/**
 * loreSection integration test — audience-constrained world-lore injection.
 *
 * The live production path (`loreSection.build`) resolves the speaking actor's
 * identity (race from the `species` permanent trait) and gates world + actor
 * lore through `isLoreVisibleTo` BEFORE cooldown/constant/selective activation.
 *
 * This test defends the dark-elves-vs-humans scenario end-to-end at the section
 * level, deterministically (loreSection has no probabilistic step):
 *   - a world-lore entry scoped to race "dark elf" is WITHHELD from a human speaker;
 *   - the SAME entry is REVEALED to a dark-elf speaker in the same world.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { estimateTokens, } from "../../../chat/token-utils";
import { PromptSection, } from "../../../config/sections/prompt";
import { ItemRarity, MessageRole, MessageStatus, MessageVisibility, } from "../../../db/enums";
import { TraitCategory, } from "../../../db/enums-character";
import {
  LoreEntryStatus,
  LorePosition,
} from "../../../db/enums-story";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, } from "../../../test-utils/create-test-db";
import {
  insertActors,
  insertCharacterPermanentTraits,
  insertChats,
  insertMessages,
  insertUsers,
  insertWorldEventSteerings,
  insertWorldLoreEntries,
  insertWorlds,
  insertWorldTimelineEvents,
} from "../../../test-utils/insert-helpers";
import type { AssembleContext, LoreScanTraceEntry, } from "../types";
import { loreSection, MAX_CONVERGENT_EVENTS, MAX_LORE_TOKENS, MAX_PROMPT_STEERINGS, } from "./lore";

describe("loreSection — audience-constrained world-lore injection", () => {
  const elfLore = "The underground castle was abandoned centuries ago.";

  // Insert-helper opts type generated columns as Generated<T>; cast through `unknown`
  // (plain literals are otherwise rejected by the branded type).
  const enabled = LoreEntryStatus.Enabled;
  const constantOne = 1;
  const beforeChar = LorePosition.BeforeChar;
  const noCooldown = 0;

  /**
   * @param db
   */
  async function setupWorld(db: Kysely<DB>,): Promise<{ worldId: string; elfId: string; humanId: string }> {
    await insertUsers(db, "gm", "GM",);
    const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

    await insertActors(db, "Human",);
    await insertActors(db, "Dark Elf",);
    const actors = await db.selectFrom("actors",).select(["id", "display_name",],).execute();
    const humanId = actors.find((a,) => a.display_name === "Human")!.id;
    const elfId = actors.find((a,) => a.display_name === "Dark Elf")!.id;

    await insertWorlds(db, user.id, "Castle World",);
    const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const worldId = world.id;

    // Dark-elf race identity (species permanent trait).
    const now = new Date().toISOString();
    await insertCharacterPermanentTraits(
      db,
      elfId,
      TraitCategory.Identity,
      "species",
      "dark elf",
      now,
      now,
    );

    // One world-lore entry scoped to race "dark elf", always-eligible (constant).
    await insertWorldLoreEntries(db, worldId, elfLore, {
      audience_scope: JSON.stringify({ subject: { kind: "race", race: "dark elf", }, },),
      enabled,
      constant: constantOne,
      position: beforeChar,
      cooldown_seconds: noCooldown,
    },);

    return { worldId, elfId, humanId, };
  }

  /**
   * @param db
   * @param worldId
   * @param actorId
   * @param displayName
   */
  function ctxFor(db: Kysely<DB>, worldId: string, actorId: string, displayName: string,): AssembleContext {
    return {
      db,
      actor: {
        id: actorId,
        display_name: displayName,
        system_prompt: null,
        description: null,
        personality: null,
        scenario: null,
        post_history_instructions: null,
        mes_example: null,
        agent_role: null,
      },
      chat: { id: "chat-lore-1", mode: "story", world_id: worldId, current_location_id: null, },
      // Empty selective-keys avoids a `recentUserWords` DB lookup; constant entries
      // activate regardless of keywords, so this is safe.
      params: { actorId, chatId: "chat-lore-1", modelId: "test-model", selectiveKeys: [], },
      isStory: true,
      tokenBudget: 4000,
    };
  }

  test("withholds race-scoped world lore from a human, reveals it to a dark elf", async () => {
    try {
      createLogger({ level: "error", },);
    } catch {
      // Already initialized — ignore.
    }

    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, elfId, humanId, } = await setupWorld(db,);

      // A human (no species trait => race "human") must NOT receive the elf-scoped lore.
      const humanMessages = await loreSection.build(ctxFor(db, worldId, humanId, "Human",),);
      const humanText = humanMessages.map((m,) => m.content).join("\n",);
      expect(humanText,).not.toContain("abandoned centuries ago",);

      // A dark elf (species trait "dark elf") MUST receive the same entry.
      const elfMessages = await loreSection.build(ctxFor(db, worldId, elfId, "Dark Elf",),);
      const elfText = elfMessages.map((m,) => m.content).join("\n",);
      expect(elfText,).toContain("abandoned centuries ago",);
      expect(elfMessages.some((m,) => m.content.includes("lore",)),).toBe(true,);
    } finally {
      sqlite.close();
    }
  });

  test("injects worlds.description/lore as budgeted constant bible, reserving budget before entries", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, humanId, } = await setupWorld(db,);
      const bible = Array.from({ length: 80, }, () => "bibleword",).join(" ",);
      await db.updateTable("worlds",).set({ description: bible, lore: "BIBLE_LORE_SENTINEL", token_budget: 30, },)
        .where("id", "=", worldId,).execute();

      // Non-constant, non-selective entry: admitted normally, but must lose
      // the budget pass once the (pinned) bible reserves the whole envelope.
      await insertWorldLoreEntries(db, worldId, "COMPETITOR_ENTRY_SENTINEL", {
        enabled,
        constant: 0,
        position: beforeChar,
        cooldown_seconds: noCooldown,
      },);

      const messages = await loreSection.build(ctxFor(db, worldId, humanId, "Human",),);
      const text = messages.map((m,) => m.content).join("\n",);
      expect(text,).toContain("bibleword",);
      expect(text,).toContain("BIBLE_LORE_SENTINEL",);
      expect(text,).not.toContain("COMPETITOR_ENTRY_SENTINEL",);
    } finally {
      sqlite.close();
    }
  });
});

/**
 * loreSection activation-condition tests (FEAT-055).
 *
 * Covers the enriched selective-activation surface: regex keys, AND/OR key
 * groups, conversation-depth scanning, probability gating, and priority
 * ordering. Each drives the real `loreSection.build` path with the conversation
 * scanned from the DB (no selective-keys override), so activation is decided
 * purely by the condition under test.
 */
describe("loreSection — activation conditions (FEAT-055)", () => {
  const enabled = LoreEntryStatus.Enabled;
  const selectiveOne = 1;
  const constantZero = 0;
  const beforeChar = LorePosition.BeforeChar;
  const noCooldown = 0;

  const CHAT_ID = "lore-activation-chat";

  /**
   * Create a user/actor/world/chat with a given conversation history (messages
   * supplied in chronological order; the LAST is the most recent). No lore
   * entries are inserted here — tests add entries per condition.
   * @param db
   * @param messages
   */
  async function setupWorld(
    db: Kysely<DB>,
    messages: string[],
  ): Promise<{ worldId: string; actorId: string }> {
    await insertUsers(db, "gm", "GM",);
    const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

    await insertActors(db, "Hero",);
    const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const actorId = actor.id;

    await insertWorlds(db, user.id, "Activation World",);
    const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const worldId = world.id;

    await insertChats(db, "Activation Chat", user.id, { id: CHAT_ID as never, world_id: worldId, },);

    const baseTime = Date.UTC(2026, 0, 1,);
    for (const [i, msg,] of messages.entries()) {
      await insertMessages(
        db,
        CHAT_ID,
        actorId,
        MessageRole.User,
        msg,
        {
          status: MessageStatus.Confirmed,
          visibility: MessageVisibility.Visible,
          created_at: new Date(baseTime + i * 60_000,).toISOString(),
        },
      );
    }

    return { worldId, actorId, };
  }

  /**
   * @param db
   * @param worldId
   * @param actorId
   */
  function ctxFor(db: Kysely<DB>, worldId: string, actorId: string,): AssembleContext {
    return {
      db,
      actor: {
        id: actorId,
        display_name: "Hero",
        system_prompt: null,
        description: null,
        personality: null,
        scenario: null,
        post_history_instructions: null,
        mes_example: null,
        agent_role: null,
      },
      chat: { id: CHAT_ID, mode: "story", world_id: worldId, current_location_id: null, },
      // No selective-keys override: the section must scan the conversation from DB.
      params: { actorId, chatId: CHAT_ID, modelId: "test-model", },
      isStory: true,
      tokenBudget: 4000,
    };
  }

  /** Fields the activation tests vary — structurally compatible with the helper opts. */
  interface ActivationLoreOpts {
    keys?: string;
    key_type?: string;
    key_groups?: string;
    scan_depth?: number;
    activation_chance?: number;
    priority?: number;
  }

  /**
   * Insert one unconstrained selective world-lore entry and render the section.
   * @param db
   * @param worldId
   * @param actorId
   * @param loreContent
   * @param loreOpts
   */
  async function render(
    db: Kysely<DB>,
    worldId: string,
    actorId: string,
    loreContent: string,
    loreOpts: ActivationLoreOpts,
  ): Promise<string> {
    await insertWorldLoreEntries(db, worldId, loreContent, {
      selective: selectiveOne,
      constant: constantZero,
      enabled,
      position: beforeChar,
      cooldown_seconds: noCooldown,
      ...loreOpts,
    },);

    const built = await loreSection.build(ctxFor(db, worldId, actorId,),);
    return built.map((m,) => m.content).join("\n",);
  }

  test("regex key activates on any part of the scanned conversation window", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["Plan your next move.", "The queen is Elara.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Elara is the rightful queen.",
        { key_type: "regex", keys: JSON.stringify([String.raw`\bElara\b`,],), },
      );

      expect(text,).toContain("Elara is the rightful queen.",);
    } finally {
      sqlite.close();
    }
  });

  test("invalid regex key is treated as no-match and never crashes prompt assembly", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["Plan your next move.", "The queen is Elara.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Unreachable lore.",
        { key_type: "regex", keys: JSON.stringify(["[",],), },
      );

      expect(text,).not.toContain("Unreachable lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("key groups: AND within a group satisfies activation", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["The wolf is in the forest.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Forest wolf lore.",
        { key_groups: JSON.stringify([["wolf", "forest",], ["beast",],],), },
      );

      expect(text,).toContain("Forest wolf lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("key groups: OR across groups activates via any single group", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["A beast stalks the road.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Beast lore.",
        { key_groups: JSON.stringify([["wolf", "forest",], ["beast",],],), },
      );

      expect(text,).toContain("Beast lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("key groups: no group satisfied means no activation", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["A wolf howls.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Lost lore.",
        { key_groups: JSON.stringify([["wolf", "forest",], ["beast",],],), },
      );

      expect(text,).not.toContain("Lost lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("scan_depth 1 does not activate on an older message", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      // "forest" appears only in the OLDER message; the newest mentions "road".
      const messages = ["The forest rustles.", "They take the road.",];
      const { worldId, actorId, } = await setupWorld(db, messages,);
      const text = await render(
        db,
        worldId,
        actorId,
        "Deep forest lore.",
        { keys: JSON.stringify(["forest",],), },
      );

      expect(text,).not.toContain("Deep forest lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("scan_depth 2 activates on an older message", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const messages = ["The forest rustles.", "They take the road.",];
      const { worldId, actorId, } = await setupWorld(db, messages,);
      const text = await render(
        db,
        worldId,
        actorId,
        "Deep forest lore.",
        { keys: JSON.stringify(["forest",],), scan_depth: 2, },
      );

      expect(text,).toContain("Deep forest lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("scan_depth is clamped to a maximum of 10", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const messages = ["The forest rustles.", "They take the road.",];
      const { worldId, actorId, } = await setupWorld(db, messages,);
      const text = await render(
        db,
        worldId,
        actorId,
        "Deep forest lore.",
        { keys: JSON.stringify(["forest",],), scan_depth: 99, },
      );

      // Clamped max 10 still covers the 2-message window → activates.
      expect(text,).toContain("Deep forest lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("activation_chance 1 always injects", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["The wolf is near.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Always lore.",
        { keys: JSON.stringify(["wolf",],), activation_chance: 1, },
      );

      expect(text,).toContain("Always lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("activation_chance 0 never injects", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["The wolf is near.",],);
      const text = await render(
        db,
        worldId,
        actorId,
        "Never lore.",
        { keys: JSON.stringify(["wolf",],), activation_chance: 0, },
      );

      expect(text,).not.toContain("Never lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("selective entry with empty keys still activates (backward compatible)", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["The wolf is near.",],);
      // No keys/group/regex → treated as always-active, matching pre-FEAT-055 behavior.
      const text = await render(db, worldId, actorId, "Unconditioned lore.", {},);
      expect(text,).toContain("Unconditioned lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("priority orders included entries high-first", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["The wolf is near.",],);

      await insertWorldLoreEntries(db, worldId, "Low priority lore.", {
        keys: '["wolf"]',
        selective: selectiveOne,
        constant: constantZero,
        enabled,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 1,
      } as never,);

      await insertWorldLoreEntries(db, worldId, "High priority lore.", {
        keys: '["wolf"]',
        selective: selectiveOne,
        constant: constantZero,
        enabled,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 10,
      } as never,);

      const text = (await loreSection.build(ctxFor(db, worldId, actorId,),))
        .map((m,) => m.content).join("\n",);

      const lowIdx = text.indexOf("Low priority lore.",);
      const highIdx = text.indexOf("High priority lore.",);
      expect(lowIdx,).toBeGreaterThan(-1,);
      expect(highIdx,).toBeGreaterThan(-1,);
      expect(highIdx,).toBeLessThan(lowIdx,);
    } finally {
      sqlite.close();
    }
  });
});

/** */
function createLoggerSafe(): void {
  try {
    createLogger({ level: "error", },);
  } catch {
    // Already initialized — ignore.
  }
}

/**
 * Lifecycle gating tests (TASK-world-lore-lifecycle-confidence-decay-distortion).
 *
 * Drives the live `loreSection.build` path with `worlds.rules` set so the
 * `lifecycle_config` block is read. Three observable behaviors:
 *   - low-confidence rows are DROPPED from the prompt;
 *   - rows whose `distortion_level >= cap` are WRAPPED in `<disputed>`;
 *   - the legacy default `confidence=100, distortion=0` row is identity
 *     (kept, plain, not disputed) — preserves existing behavior.
 */
describe("loreSection — lifecycle confidence/decay/distortion gating", () => {
  const enabled = LoreEntryStatus.Enabled;
  const constantOne = 1;
  const beforeChar = LorePosition.BeforeChar;
  const noCooldown = 0;
  const CHAT_ID = "lore-lifecycle-chat";

  /**
   * @param db
   * @param rules
   */
  async function setupWorld(
    db: Kysely<DB>,
    rules: string,
  ): Promise<{ worldId: string; actorId: string }> {
    await insertUsers(db, "gm", "GM",);
    const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    await insertActors(db, "Hero",);
    const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const actorId = actor.id;
    await insertWorlds(db, user.id, "Lifecycle World", { rules, },);
    const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const worldId = world.id;
    await insertChats(db, "Lifecycle Chat", user.id, { id: CHAT_ID as never, world_id: worldId, },);
    return { worldId, actorId, };
  }

  /**
   * @param db
   * @param worldId
   * @param actorId
   */
  function ctxFor(db: Kysely<DB>, worldId: string, actorId: string,): AssembleContext {
    return {
      db,
      actor: {
        id: actorId,
        display_name: "Hero",
        system_prompt: null,
        description: null,
        personality: null,
        scenario: null,
        post_history_instructions: null,
        mes_example: null,
        agent_role: null,
      },
      chat: { id: CHAT_ID, mode: "story", world_id: worldId, current_location_id: null, },
      params: { actorId, chatId: CHAT_ID, modelId: "test-model", selectiveKeys: [], },
      isStory: true,
      tokenBudget: 4000,
    };
  }

  test("drops entries below the configured confidence floor", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const rules = JSON.stringify({
        lifecycle_config: { min_confidence: 80, decay_per_day: 0, distortion_cap: 100, },
      },);

      const { worldId, actorId, } = await setupWorld(db, rules,);

      await insertWorldLoreEntries(db, worldId, "Keep me.", {
        enabled,
        constant: constantOne,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 100,
      },);

      await insertWorldLoreEntries(db, worldId, "Drop me.", {
        enabled,
        constant: constantOne,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 50,
        confidence: 20,
      },);

      const text = (await loreSection.build(ctxFor(db, worldId, actorId,),))
        .map((m,) => m.content).join("\n",);

      expect(text,).toContain("Keep me.",);
      expect(text,).not.toContain("Drop me.",);
    } finally {
      sqlite.close();
    }
  });

  test("wraps entries that cross the distortion_cap in <disputed>", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const rules = JSON.stringify({
        lifecycle_config: { min_confidence: 0, decay_per_day: 0, distortion_cap: 50, },
      },);

      const { worldId, actorId, } = await setupWorld(db, rules,);

      await insertWorldLoreEntries(db, worldId, "Plain lore.", {
        enabled,
        constant: constantOne,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 100,
      },);

      await insertWorldLoreEntries(db, worldId, "Heavily distorted lore.", {
        enabled,
        constant: constantOne,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 50,
        distortion_level: 90,
      },);

      const text = (await loreSection.build(ctxFor(db, worldId, actorId,),))
        .map((m,) => m.content).join("\n",);

      expect(text,).toContain("Plain lore.",);
      expect(text,).toContain("[disputed] Heavily distorted lore.",);
      expect(text,).not.toContain("[disputed] Plain lore.",);
    } finally {
      sqlite.close();
    }
  });

  test("legacy default rows (confidence=100, distortion=0) are identity for unconfigured worlds", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, "{}",);
      await insertWorldLoreEntries(db, worldId, "Legacy default lore.", {
        enabled,
        constant: constantOne,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 100,
      },);

      const text = (await loreSection.build(ctxFor(db, worldId, actorId,),))
        .map((m,) => m.content).join("\n",);

      expect(text,).toContain("Legacy default lore.",);
      expect(text,).not.toContain("<disputed>",);
    } finally {
      sqlite.close();
    }
  });

  test("writes last_verified on included world-lore rows (minimal producer)", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, "{}",);
      // cooldown_seconds >= 1 gates the activation-tracking write;
      // with 0 the section skips the update path entirely.
      await insertWorldLoreEntries(db, worldId, "Verified in prompt.", {
        enabled,
        constant: constantOne,
        position: beforeChar,
        cooldown_seconds: 60,
        priority: 100,
      },);

      const beforeRender = await db
        .selectFrom("world_lore_entries",)
        .select(["last_verified", "last_activated",],)
        .where("world_id", "=", worldId,)
        .executeTakeFirstOrThrow();

      expect(beforeRender.last_verified,).toBeNull();
      expect(beforeRender.last_activated,).toBeNull();

      await loreSection.build(ctxFor(db, worldId, actorId,),);

      const afterRender = await db
        .selectFrom("world_lore_entries",)
        .select(["last_verified", "last_activated",],)
        .where("world_id", "=", worldId,)
        .executeTakeFirstOrThrow();

      // Both timestamps are set together by the producer path.
      expect(afterRender.last_activated,).not.toBeNull();
      expect(afterRender.last_verified,).not.toBeNull();
      expect(afterRender.last_verified,).toBe(afterRender.last_activated,);
    } finally {
      sqlite.close();
    }
  });
});

/**
 * loreSection timeline injection (epic-timeline-system lore-injection AC):
 * pending steerings inject as audience-scoped foreshadowing scoped to the
 * chat's branch; convergent world events surface sibling stories while
 * excluding the caller's own. Bracket sentinels survive wrapSection escaping
 * like [disputed].
 */
describe("loreSection — timeline foreshadowing + convergence injection", () => {
  const CHAT_ID = "chat-tl-a";

  try {
    createLogger({ level: "error", },);
  } catch {
    // Already initialized — ignore.
  }

  /**
   * @param db
   */
  async function setupWorld(db: Kysely<DB>,): Promise<{ worldId: string; actorId: string }> {
    await insertUsers(db, "gm", "GM",);
    const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

    await insertActors(db, "Seer",);
    const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

    await insertWorlds(db, user.id, "Timeline World",);
    const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    return { worldId: world.id, actorId: actor.id, };
  }

  /**
   * @param db
   * @param worldId
   * @param actorId
   * @param timelineId — omit to simulate a caller without the chat projection
   */
  function ctxFor(db: Kysely<DB>, worldId: string, actorId: string, timelineId?: string,): AssembleContext {
    return {
      db,
      actor: {
        id: actorId,
        display_name: "Seer",
        system_prompt: null,
        description: null,
        personality: null,
        scenario: null,
        post_history_instructions: null,
        mes_example: null,
        agent_role: null,
      },
      chat: {
        id: CHAT_ID,
        mode: "story",
        world_id: worldId,
        timeline_id: timelineId ?? null,
        current_location_id: null,
      },
      params: { actorId, chatId: CHAT_ID, modelId: "test-model", selectiveKeys: [], },
      isStory: true,
      tokenBudget: 4000,
    };
  }

  test("injects pending steerings (branch + audience scoped) and sibling-story events", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db,);

      await insertWorldEventSteerings(db, worldId, "A comet approaches the valley.", {
        timeline_id: "prime",
        status: "pending",
      },);

      await insertWorldEventSteerings(db, worldId, "Elves-only omen.", {
        timeline_id: "prime",
        status: "pending",
        audience_scope: JSON.stringify({ subject: { kind: "race", race: "dark elf", }, },),
      },);

      await insertWorldEventSteerings(db, worldId, "Dark-age fork omen.", {
        timeline_id: "dark-age",
        status: "pending",
      },);

      await insertWorldEventSteerings(db, worldId, "Already-manifested omen.", {
        timeline_id: "prime",
        status: "manifested",
      },);

      await insertWorldTimelineEvents(
        db,
        worldId,
        "world_lore_update",
        "The bridge burned in the east.",
        "2024-06-01T00:00:00Z",
        { story_id: "chat-tl-b", },
      );

      await insertWorldTimelineEvents(db, worldId, "world_lore_update", "Own scouting trip.", "2024-06-02T00:00:00Z", {
        story_id: CHAT_ID,
      },);

      const text = (await loreSection.build(ctxFor(db, worldId, actorId, "prime",),)).map((m,) => m.content).join(
        "\n",
      );

      expect(text,).toContain("[foreshadowing] A comet approaches the valley.",);
      expect(text,).not.toContain("Elves-only omen",);
      expect(text,).not.toContain("Dark-age fork omen",);
      expect(text,).not.toContain("Already-manifested omen",);
      expect(text,).toContain("[sibling story] The bridge burned in the east.",);
      expect(text,).not.toContain("Own scouting trip",);
    } finally {
      await sqlite.close();
    }
  });

  test("injection caps hold (5 steerings, 10 convergent events)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db,);

      for (let i = 0; i < MAX_PROMPT_STEERINGS + 2; i++) {
        await insertWorldEventSteerings(db, worldId, `Omen ${i}.`, { timeline_id: "prime", status: "pending", },);
      }

      for (let i = 0; i < MAX_CONVERGENT_EVENTS + 2; i++) {
        await insertWorldTimelineEvents(
          db,
          worldId,
          "world_lore_update",
          `Sibling event ${i}.`,
          `2024-05-${String(i + 1,).padStart(2, "0",)}T00:00:00Z`,
          { story_id: "chat-tl-b", },
        );
      }

      const text = (await loreSection.build(ctxFor(db, worldId, actorId, "prime",),)).map((m,) => m.content).join(
        "\n",
      );

      expect(text.split("[foreshadowing]",).length - 1,).toBe(MAX_PROMPT_STEERINGS,);
      expect(text.split("[sibling story]",).length - 1,).toBe(MAX_CONVERGENT_EVENTS,);
    } finally {
      await sqlite.close();
    }
  });

  test("without a chat branch projection the section stays world-scoped", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db,);
      await insertWorldEventSteerings(db, worldId, "Dark-age fork omen.", {
        timeline_id: "dark-age",
        status: "pending",
      },);

      const text = (await loreSection.build(ctxFor(db, worldId, actorId,),)).map((m,) => m.content).join("\n",);
      expect(text,).toContain("[foreshadowing] Dark-age fork omen.",);
    } finally {
      await sqlite.close();
    }
  });
});

/**
 * loreSection token-budget cap (TASK-ctx-lore-budget).
 *
 * The lore section was historically never budgeted — an over-1024-token
 * activation set must trim low-priority entries while constant entries
 * (pinned in the shared selector) always survive.
 */
describe("loreSection — token budget cap", () => {
  const enabled = LoreEntryStatus.Enabled;
  const beforeChar = LorePosition.BeforeChar;
  const noCooldown = 0;

  /** 3000 chars → ~750 estimated tokens per entry (chars / 4). */
  const HEAVY = 3000;

  test("MAX_LORE_TOKENS pins the cap the budget fixture relies on", () => {
    expect(MAX_LORE_TOKENS,).toBe(1024,);
  });

  test("low-priority entries drop when activations exceed MAX_LORE_TOKENS", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "gm", "GM",);
      const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertActors(db, "Speaker",);
      const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertWorlds(db, user.id, "Budget World",);
      const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

      // Constant entry — pinned, must survive regardless of budget pressure.
      await insertWorldLoreEntries(db, world.id, "CONSTANT-PIN", {
        enabled,
        constant: 1,
        position: beforeChar,
        cooldown_seconds: noCooldown,
      },);

      // Three heavy non-constant entries (750 tokens each): only ~1024/750 →
      // one fits beside the pinned entry; priority decides which.
      await insertWorldLoreEntries(db, world.id, `LOW-${"y".repeat(HEAVY,)}`, {
        enabled,
        constant: 0,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 1,
      },);

      await insertWorldLoreEntries(db, world.id, `MID-${"y".repeat(HEAVY,)}`, {
        enabled,
        constant: 0,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 5,
      },);

      await insertWorldLoreEntries(db, world.id, `HIGH-${"y".repeat(HEAVY,)}`, {
        enabled,
        constant: 0,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 10,
      },);

      const ctx: AssembleContext = {
        db,
        actor: {
          id: actor.id,
          display_name: "Speaker",
          system_prompt: null,
          description: null,
          personality: null,
          scenario: null,
          post_history_instructions: null,
          mes_example: null,
          agent_role: null,
        },
        chat: { id: "chat-lore-budget", mode: "story", world_id: world.id, current_location_id: null, },
        params: { actorId: actor.id, chatId: "chat-lore-budget", modelId: "test-model", selectiveKeys: [], },
        isStory: true,
        tokenBudget: 8000,
      };

      const text = (await loreSection.build(ctx,)).map((m,) => m.content).join("\n",);

      expect(text,).toContain("CONSTANT-PIN",);
      expect(text,).toContain("HIGH-",);
      expect(text,).not.toContain("MID-",);
      expect(text,).not.toContain("LOW-",);
    } finally {
      await sqlite.close();
    }
  });

  test("prompt.loreTokenBudget config tightens the cap", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "gm", "GM",);
      const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertActors(db, "Speaker",);
      const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertWorlds(db, user.id, "Budget World",);
      const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

      await insertWorldLoreEntries(db, world.id, "CONSTANT-PIN", {
        enabled,
        constant: 1,
        position: beforeChar,
        cooldown_seconds: noCooldown,
      },);

      // One 750-token non-constant entry: fits the default 1024 budget beside
      // the pin, but must drop when the config tightens the budget to 256.
      await insertWorldLoreEntries(db, world.id, `HIGH-${"y".repeat(HEAVY,)}`, {
        enabled,
        constant: 0,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 10,
      },);

      const ctx: AssembleContext = {
        db,
        actor: {
          id: actor.id,
          display_name: "Speaker",
          system_prompt: null,
          description: null,
          personality: null,
          scenario: null,
          post_history_instructions: null,
          mes_example: null,
          agent_role: null,
        },
        chat: { id: "chat-lore-budget-cfg", mode: "story", world_id: world.id, current_location_id: null, },
        params: { actorId: actor.id, chatId: "chat-lore-budget-cfg", modelId: "test-model", selectiveKeys: [], },
        isStory: true,
        tokenBudget: 8000,
        config: {
          prompt: new PromptSection({ loreTokenBudget: 256, },),
        } as AssembleContext["config"],
      };

      const text = (await loreSection.build(ctx,)).map((m,) => m.content).join("\n",);

      // The pinned constant survives (respectPins); the 750-token entry no
      // longer fits the tightened budget.
      expect(text,).toContain("CONSTANT-PIN",);
      expect(text,).not.toContain("HIGH-",);
    } finally {
      await sqlite.close();
    }
  });

  test("timeline lines are reserved inside the lore budget", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "gm", "GM",);
      const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertActors(db, "Speaker",);
      const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertWorlds(db, user.id, "Reserve World",);
      const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

      // A heavy selective entry that would consume the whole budget alone.
      await insertWorldLoreEntries(db, world.id, `HEAVY-${"y".repeat(HEAVY,)}`, {
        enabled,
        constant: 0,
        position: beforeChar,
        cooldown_seconds: noCooldown,
        priority: 10,
      },);

      // A long foreshadowing line whose tokens must be reserved first.
      await insertWorldEventSteerings(db, world.id, "o".repeat(400,), { timeline_id: "prime", status: "pending", },);

      const budget = 256;
      const ctx: AssembleContext = {
        db,
        actor: {
          id: actor.id,
          display_name: "Speaker",
          system_prompt: null,
          description: null,
          personality: null,
          scenario: null,
          post_history_instructions: null,
          mes_example: null,
          agent_role: null,
        },
        chat: { id: "chat-lore-reserve", mode: "story", world_id: world.id, current_location_id: null, },
        params: { actorId: actor.id, chatId: "chat-lore-reserve", modelId: "test-model", selectiveKeys: [], },
        isStory: true,
        tokenBudget: 8000,
        config: {
          prompt: new PromptSection({ loreTokenBudget: budget, },),
        } as AssembleContext["config"],
      };

      const text = (await loreSection.build(ctx,)).map((m,) => m.content).join("\n",);

      expect(text,).toContain("[foreshadowing]",);
      // The omen is kept and the heavy entry yields: total stays in budget.
      expect(text,).not.toContain("HEAVY-",);
      expect(estimateTokens(text,),).toBeLessThanOrEqual(budget,);
    } finally {
      await sqlite.close();
    }
  });

  test("prompt.loreMaxCandidates bounds the loaded candidate pool", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "gm", "GM",);
      const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertActors(db, "Speaker",);
      const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertWorlds(db, user.id, "Bounded World",);
      const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

      for (const [i, marker,] of ["PIN-A", "PIN-B",].entries()) {
        await insertWorldLoreEntries(db, world.id, marker, {
          enabled,
          constant: 1,
          position: beforeChar,
          cooldown_seconds: noCooldown,
          insertion_order: i,
        },);
      }

      const ctx: AssembleContext = {
        db,
        actor: {
          id: actor.id,
          display_name: "Speaker",
          system_prompt: null,
          description: null,
          personality: null,
          scenario: null,
          post_history_instructions: null,
          mes_example: null,
          agent_role: null,
        },
        chat: { id: "chat-lore-bounded", mode: "story", world_id: world.id, current_location_id: null, },
        params: { actorId: actor.id, chatId: "chat-lore-bounded", modelId: "test-model", selectiveKeys: [], },
        isStory: true,
        tokenBudget: 8000,
        config: {
          prompt: new PromptSection({ loreMaxCandidates: 1, },),
        } as AssembleContext["config"],
      };

      const text = (await loreSection.build(ctx,)).map((m,) => m.content).join("\n",);
      expect(text.match(/PIN-[AB]/g,) ?? [],).toHaveLength(1,);
    } finally {
      await sqlite.close();
    }
  });
});

/**
 * Budget prune order (TASK-context-budget-lore-prune-order).
 *
 * The shared selector drops lowest-ranked entries first; ranking is
 * priority desc, then matched-key relevance (the count selective activation
 * already computed), then stable insertion order. Tests drive the live
 * `loreSection.build` path with over-budget fixtures.
 */
describe("loreSection — budget prune order", () => {
  const enabled = LoreEntryStatus.Enabled;
  const selectiveOne = 1;
  const constantZero = 0;
  const beforeChar = LorePosition.BeforeChar;
  const noCooldown = 0;
  const CHAT_ID = "lore-prune-order-chat";

  /** 3000 chars → ~750 estimated tokens per entry (chars / 4). */
  const HEAVY = 3000;

  /**
   * Create a user/actor/world/chat with a given conversation history
   * (chronological order; the LAST message is the most recent).
   * @param db
   * @param messages
   */
  async function setupWorld(
    db: Kysely<DB>,
    messages: string[],
  ): Promise<{ worldId: string; actorId: string }> {
    await insertUsers(db, "gm", "GM",);
    const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();

    await insertActors(db, "Hero",);
    const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const actorId = actor.id;

    await insertWorlds(db, user.id, "Prune Order World",);
    const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
    const worldId = world.id;

    await insertChats(db, "Prune Order Chat", user.id, { id: CHAT_ID as never, world_id: worldId, },);

    const baseTime = Date.UTC(2026, 0, 1,);
    for (const [i, msg,] of messages.entries()) {
      await insertMessages(
        db,
        CHAT_ID,
        actorId,
        MessageRole.User,
        msg,
        {
          status: MessageStatus.Confirmed,
          visibility: MessageVisibility.Visible,
          created_at: new Date(baseTime + i * 60_000,).toISOString(),
        },
      );
    }

    return { worldId, actorId, };
  }

  /**
   * Insert one heavy selective world-lore entry keyed on the given words.
   * @param db
   * @param worldId
   * @param content
   * @param priority
   * @param words
   */
  async function insertHeavyKeyed(
    db: Kysely<DB>,
    worldId: string,
    content: string,
    priority: number,
    words: string[],
  ): Promise<void> {
    await insertWorldLoreEntries(db, worldId, content, {
      enabled,
      selective: selectiveOne,
      constant: constantZero,
      position: beforeChar,
      cooldown_seconds: noCooldown,
      priority,
      keys: JSON.stringify(words,),
    },);
  }

  /**
   * Render the section for the seeded chat.
   * @param db
   * @param worldId
   * @param actorId
   */
  async function render(db: Kysely<DB>, worldId: string, actorId: string,): Promise<string> {
    const built = await loreSection.build({
      db,
      actor: {
        id: actorId,
        display_name: "Hero",
        system_prompt: null,
        description: null,
        personality: null,
        scenario: null,
        post_history_instructions: null,
        mes_example: null,
        agent_role: null,
      },
      chat: { id: CHAT_ID, mode: "story", world_id: worldId, current_location_id: null, },
      // No selective-keys override: activation scans the conversation from DB.
      params: { actorId, chatId: CHAT_ID, modelId: "test-model", },
      isStory: true,
      tokenBudget: 8000,
    },);

    return built.map((m,) => m.content).join("\n",);
  }

  test("matched-key relevance breaks budget ties within one priority", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, [
        "A dragon sleeps under the mountain.",
        "The dragon and its wyrm brood stir.",
      ],);

      // SAME priority, both activate; RELEVANT has two matched keys
      // (dragon + wyrm), STALE only one (dragon). STALE is inserted FIRST,
      // so the old insertion-order tie-break would have kept STALE.
      await insertHeavyKeyed(db, worldId, `STALE-${"y".repeat(HEAVY,)}`, 5, ["dragon",],);
      await insertHeavyKeyed(db, worldId, `RELEVANT-${"y".repeat(HEAVY,)}`, 5, ["dragon", "wyrm",],);

      const text = await render(db, worldId, actorId,);

      expect(text,).toContain("RELEVANT-",);
      expect(text,).not.toContain("STALE-",);
    } finally {
      await sqlite.close();
    }
  });

  test("fully-tied entries keep insertion order deterministically", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["A dragon sleeps.",],);

      // Same priority, one matched key each — the earlier-inserted entry wins.
      await insertHeavyKeyed(db, worldId, `FIRST-${"y".repeat(HEAVY,)}`, 5, ["dragon",],);
      await insertHeavyKeyed(db, worldId, `SECOND-${"y".repeat(HEAVY,)}`, 5, ["dragon",],);

      const text = await render(db, worldId, actorId,);

      expect(text,).toContain("FIRST-",);
      expect(text,).not.toContain("SECOND-",);
    } finally {
      await sqlite.close();
    }
  });

  test("admitted content never exceeds the configured budget", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["A dragon sleeps.",],);

      // Three heavy entries: only one fits beside the (tiny) others.
      await insertHeavyKeyed(db, worldId, `A-${"y".repeat(HEAVY,)}`, 10, ["dragon",],);
      await insertHeavyKeyed(db, worldId, `B-${"y".repeat(HEAVY,)}`, 5, ["dragon",],);
      await insertHeavyKeyed(db, worldId, `C-${"y".repeat(HEAVY,)}`, 1, ["dragon",],);

      const text = await render(db, worldId, actorId,);

      expect(text,).toContain("A-",);
      expect(text,).not.toContain("B-",);
      expect(text,).not.toContain("C-",);

      const inner = text.slice(text.indexOf(">\n",) + 2, text.lastIndexOf("\n<",),);
      expect(estimateTokens(inner,),).toBeLessThanOrEqual(MAX_LORE_TOKENS,);
    } finally {
      await sqlite.close();
    }
  });

  test("output is byte-identical to the unpruned order when everything fits", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      const { worldId, actorId, } = await setupWorld(db, ["A dragon sleeps.",],);

      await insertHeavyKeyed(db, worldId, "Low priority lore.", 3, ["dragon",],);
      await insertHeavyKeyed(db, worldId, "High priority lore.", 7, ["dragon",],);

      const text = await render(db, worldId, actorId,);

      expect(text,).toBe("<lore>\nHigh priority lore.\n\nLow priority lore.\n</lore>",);
    } finally {
      await sqlite.close();
    }
  });
});

/**
 * loreSection scan trace (Pyre \u00a72.2) + determinism seam (Pyre \u00a72.1): every
 * scanned row lands on `ctx.loreTrace` with its final gate reason, and the
 * stochastic gates draw from the injected `ctx.randomFn`, not `Math.random`.
 */
describe("loreSection \u2014 scan trace + injected randomFn", () => {
  const enabled = LoreEntryStatus.Enabled;
  const beforeChar = LorePosition.BeforeChar;
  const CHAT_ID = "lore-trace-chat";

  test("records the final gate reason per scanned entry", async () => {
    createLoggerSafe();
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "gm", "GM",);
      const user = await db.selectFrom("users",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertActors(db, "Hero",);
      const actor = await db.selectFrom("actors",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertWorlds(db, user.id, "Trace World",);
      const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await insertChats(db, "Trace Chat", user.id, { id: CHAT_ID as never, world_id: world.id, },);
      await insertMessages(db, CHAT_ID, actor.id, MessageRole.User, "The dragon sleeps.", {
        status: MessageStatus.Confirmed,
        visibility: MessageVisibility.Visible,
        created_at: new Date(Date.UTC(2026, 0, 1,),).toISOString(),
      },);

      const base = { enabled, position: beforeChar, cooldown_seconds: 0, };
      await insertWorldLoreEntries(db, world.id, "Constant lore fires.", {
        ...base,
        id: "trace-constant",
        constant: 1,
      },);

      await insertWorldLoreEntries(db, world.id, "Dragon lore fires.", {
        ...base,
        id: "trace-matched",
        selective: 1,
        keys: JSON.stringify(["dragon",],),
      },);

      await insertWorldLoreEntries(db, world.id, "Moon lore stays hidden.", {
        ...base,
        id: "trace-nomatch",
        selective: 1,
        keys: JSON.stringify(["moon",],),
      },);

      await insertWorldLoreEntries(db, world.id, "Chance lore blocked.", {
        ...base,
        id: "trace-chance",
        constant: 1,
        activation_chance: 0.5,
      },);

      await insertWorldLoreEntries(db, world.id, "Rarity lore blocked.", {
        ...base,
        id: "trace-rarity",
        constant: 1,
        rarity: ItemRarity.Artifact,
      },);

      await insertWorldLoreEntries(db, world.id, "Elf-only lore blocked.", {
        ...base,
        id: "trace-audience",
        constant: 1,
        audience_scope: JSON.stringify({ subject: { kind: "race", race: "dark elf", }, },),
      },);

      // Both rolls block either stochastic gate regardless of load order:
      // 0.9 and 0.5 are >= the 0.5 chance and >= the 0.1 artifact weight.
      const rolls = [0.9, 0.5,];
      const trace: LoreScanTraceEntry[] = [];
      const ctx: AssembleContext = {
        db,
        actor: {
          id: actor.id,
          display_name: "Hero",
          system_prompt: null,
          description: null,
          personality: null,
          scenario: null,
          post_history_instructions: null,
          mes_example: null,
          agent_role: null,
        },
        chat: { id: CHAT_ID, mode: "story", world_id: world.id, current_location_id: null, },
        params: { actorId: actor.id, chatId: CHAT_ID, modelId: "test-model", },
        isStory: true,
        tokenBudget: 4000,
        randomFn: () => rolls.shift() ?? 0.99,
        loreTrace: trace,
      };

      const built = await loreSection.build(ctx,);
      const text = built.map((m,) => m.content).join("\n",);
      expect(text,).toContain("Constant lore fires.",);
      expect(text,).toContain("Dragon lore fires.",);
      expect(text,).not.toContain("Moon lore",);
      expect(text,).not.toContain("blocked.",);

      expect(trace.length,).toBe(6,);
      const byId = new Map(trace.map((t,) => [t.entryId, t,]),);
      expect(byId.get("trace-constant",)?.reason,).toBe("admitted",);
      expect(byId.get("trace-matched",),).toMatchObject({ reason: "matched", matched: 1, },);
      expect(byId.get("trace-nomatch",)?.reason,).toBe("no-match",);
      expect(byId.get("trace-chance",)?.reason,).toBe("activation-chance",);
      expect(byId.get("trace-rarity",)?.reason,).toBe("rarity",);
      expect(byId.get("trace-audience",)?.reason,).toBe("audience",);
    } finally {
      sqlite.close();
    }
  });
});
