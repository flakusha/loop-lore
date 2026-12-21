/**
 * Prompt assembler regression tests.
 *
 * - emotion wiring: `emotionAvatar` prompt section only fires when
 *   `params.emotion` is set; the assembler now defaults `params.emotion` to
 *   the character's persisted mood (`character_mood.current_mood`), closing
 *   the detection → prompt context loop.
 * - per-chat prompt override: `chats.prompt_override` wins over the
 *   character system prompt.
 * - post-history position: `postHistorySection` is documented to land AFTER
 *   chat history, but the previous implementation emitted `role: "system"`
 *   and was placed BEFORE `chatHistorySection` in `PROMPT_SECTIONS` — so
 *   `reorderPromptMessages` spliced it to the front of the prompt. The fix
 *   renders it as `role: "user"` AND places it after `chatHistorySection`,
 *   so the section lands at the end of the assembled messages.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { registry, } from "../plugins/registry";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertCharacterMood,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertPersonas,
  insertUsers,
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { PromptAssembler, } from "./prompt-assembler";
import { PROMPT_SECTIONS, } from "./prompt/registry";
import { cacheBandForSection, PRIORITY, SECTION_LOSSLESSNESS, } from "./prompt/types";

const EMOTION_SENTINEL = "Current emotional state:";

/**
 * @param content
 */
function hasEmotionContext(content: unknown,): boolean {
  return typeof content === "string" && content.includes(EMOTION_SENTINEL,);
}

describe("PromptAssembler emotion wiring", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let userId: string;
  let actorId: string;
  let chatId: string;
  const now = new Date().toISOString();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    userId = uid();
    actorId = uid();
    chatId = uid();
    await insertUsers(db, "tester", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "Test chat", userId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, actorId,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("injects persisted mood as params.emotion (emotionAvatar section fires)", async () => {
    await insertCharacterMood(db, actorId, now, now, now, { current_mood: "happy", } as never,);
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId, modelId: "mock", },);
    const emotionMsg = assembled.messages.find((m,) => hasEmotionContext(m.content,));
    expect(emotionMsg,).toBeDefined();
    expect(typeof emotionMsg?.content,).toBe("string",);
    expect(String(emotionMsg?.content,),).toContain("Current emotional state: happy",);
  });

  test("does not inject when the character has no mood recorded", async () => {
    const otherActor = uid();
    await insertActors(db, "Bob", { id: otherActor, user_id: userId, } as never,);
    await insertChatParticipants(db, chatId, otherActor,);
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId: otherActor, chatId, modelId: "mock", },);
    const emotionMsg = assembled.messages.find((m,) => hasEmotionContext(m.content,));
    expect(emotionMsg,).toBeUndefined();
  });

  test("impersonation injects user_persona when userId is passed", async () => {
    // The user must exist as an actor (register.ts creates id = userId) —
    // chat_participants.actor_id references actors.id.
    await insertActors(db, "Tester", { id: userId as never, user_id: userId, owner_id: userId, },);
    const heroId = uid();
    await insertActors(db, "Kaelen the Bold", {
      id: heroId as never,
      description: "A wandering swordsman.",
      personality: "Brooding but honorable.",
    },);

    // The human user's participant row carries the impersonation target.
    await insertChatParticipants(db, chatId, userId, { impersonate_actor_id: heroId, },);
    const assembler = new PromptAssembler(db,);
    const withUser = await assembler.assemble({ actorId, chatId, modelId: "mock", userId, },);
    const personaMsg = withUser.messages.find((m,) => m.content.includes("user_persona",));
    expect(personaMsg,).toBeDefined();
    expect(String(personaMsg?.content,),).toContain("Name: Kaelen the Bold",);

    // The same assemble without userId (legacy callers) must stay inert.
    const withoutUser = await assembler.assemble({ actorId, chatId, modelId: "mock", },);
    expect(withoutUser.messages.some((m,) => m.content.includes("user_persona",)),).toBe(false,);
  });

  test("impersonation wins over persona in the assembled prompt", async () => {
    const scopedUserId = uid();
    const scopedChatId = uid();
    await insertUsers(db, `persona-${scopedUserId}`, "Persona User", { id: scopedUserId, } as never,);
    await insertActors(db, "Persona User", {
      id: scopedUserId as never,
      user_id: scopedUserId,
      owner_id: scopedUserId,
    },);

    const heroId = uid();
    await insertActors(db, "Impersonated Hero", {
      id: heroId as never,
      description: "Hero description.",
    },);

    const personaId = await insertPersonas(db, scopedUserId, "Chosen Persona", {
      description: "Persona description.",
    },);

    await insertChats(db, "Persona chat", scopedUserId, { id: scopedChatId, } as never,);
    await insertChatParticipants(db, scopedChatId, actorId,);
    await insertChatParticipants(db, scopedChatId, scopedUserId, {
      impersonate_actor_id: heroId,
      persona_id: personaId,
    },);

    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({
      actorId,
      chatId: scopedChatId,
      modelId: "mock",
      userId: scopedUserId,
    },);

    const personaMsg = assembled.messages.find((m,) => m.content.includes("user_persona",));
    expect(personaMsg,).toBeDefined();
    expect(String(personaMsg?.content,),).toContain("Name: Impersonated Hero",);
    expect(String(personaMsg?.content,),).not.toContain("Chosen Persona",);
    expect(String(personaMsg?.content,),).not.toContain("Persona description.",);
  });
});

describe("PromptAssembler per-chat prompt override", () => {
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
    await insertUsers(db, "tester-ovr", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "Override chat", userId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, actorId,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("uses chat prompt_override as the system prompt when set", async () => {
    await db.updateTable("chats",).set({ prompt_override: "You are the Keeper of the Crimson Gate.", },).where(
      "id",
      "=",
      chatId,
    ).execute();

    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId, modelId: "mock", },);
    const systemMsg = assembled.messages.find((m,) => m.role === "system");
    expect(systemMsg?.content,).toContain("Keeper of the Crimson Gate",);
  });

  test("falls back to the character system prompt when no override", async () => {
    await db.updateTable("chats",).set({ prompt_override: null, },).where("id", "=", chatId,).execute();
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId, modelId: "mock", },);
    const systemMsg = assembled.messages.find((m,) => m.role === "system");
    // Alice has no explicit system_prompt; a default system section still exists.
    expect(systemMsg,).toBeDefined();
  });

  test("registry fallback never pre-empts the chat override", async () => {
    await db.updateTable("chats",).set({ prompt_override: "You are the Keeper of the Crimson Gate.", },).where(
      "id",
      "=",
      chatId,
    ).execute();

    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({
      actorId,
      chatId,
      modelId: "mock",
      systemPromptFallback: "registry assistant default",
    },);

    const systemMsg = assembled.messages.find((m,) => m.role === "system");
    expect(systemMsg?.content,).toContain("Keeper of the Crimson Gate",);
    expect(systemMsg?.content,).not.toContain("registry assistant default",);

    await db.updateTable("chats",).set({ prompt_override: null, },).where("id", "=", chatId,).execute();
  });

  test("registry fallback applies when no explicit prompt source exists", async () => {
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({
      actorId,
      chatId,
      modelId: "mock",
      systemPromptFallback: "registry assistant default",
    },);

    const systemMsg = assembled.messages.find((m,) => m.role === "system");
    expect(systemMsg?.content,).toBe("registry assistant default",);
  });
});

describe("PromptAssembler outfit wiring", () => {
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
    await insertUsers(db, "tester-outfit", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "Outfit chat", userId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, actorId,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("injects the default outfit as params.outfit (outfitContext section fires)", async () => {
    await db
      .updateTable("actors",)
      .set({ default_outfit: "armor", outfits: JSON.stringify([{ id: "armor", name: "Plate Armor", },],), },)
      .where("id", "=", actorId,)
      .execute();

    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId, modelId: "mock", },);
    const outfitMsg = assembled.messages.find(
      (m,) => typeof m.content === "string" && m.content.includes("outfit_context",),
    );

    expect(outfitMsg,).toBeDefined();
    expect(String(outfitMsg?.content,),).toContain("Plate Armor",);
    expect(assembled.sections.some((s,) => s.name === "outfitContext" && !s.dropped),).toBe(true,);
  });

  test("stays inert for emotion-only characters (no outfit bound)", async () => {
    const otherActor = uid();
    await insertActors(db, "Bob", { id: otherActor, user_id: userId, } as never,);
    await insertChatParticipants(db, chatId, otherActor,);
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId: otherActor, chatId, modelId: "mock", },);
    expect(
      assembled.messages.some((m,) => typeof m.content === "string" && m.content.includes("outfit_context",)),
    ).toBe(false,);
  });
});

describe("PromptAssembler template override entry", () => {
  test("assembleWithTemplateOverride resolves an owned LLM row and rejects strangers", async () => {
    createLogger({ level: "error", },);
    const { db, sqlite, } = await createTestDb();
    try {
      const { createTemplate, } = await import("../generation/template-service");
      const ownerId = uid();
      const aId = uid();
      const cId = uid();
      await insertUsers(db, "tester-tpl", "Tester", { id: ownerId, } as never,);
      await insertActors(db, "Alice", { id: aId, user_id: ownerId, system_prompt: "Actor prompt.", } as never,);
      await insertChats(db, "Tpl chat", ownerId, { id: cId, } as never,);
      const row = await createTemplate(db, ownerId, {
        name: "Row",
        modality: "llm",
        payload: { sections: [{ identifier: "system", role: "system", content: "", enabled: true, priority: 0, },], },
      },);

      const assembler = new PromptAssembler(db,);
      const params = { actorId: aId, chatId: cId, modelId: "mock", };
      const owned = await assembler.assembleWithTemplateOverride(params, row.id, ownerId,);
      expect(owned?.messages[0]?.content,).toContain("Actor prompt.",);
      const stranger = await assembler.assembleWithTemplateOverride(params, row.id, uid(),);
      expect(stranger,).toBeNull();
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });
});

describe("PromptAssembler two-tier custom instructions", () => {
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
    await insertUsers(db, "tester-ci", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "CI chat", userId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, actorId,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  /** Run assemble() with the account tier present (userId required). */
  async function assembleCi() {
    const assembler = new PromptAssembler(db,);
    return assembler.assemble({ actorId, chatId, modelId: "mock", userId, },);
  }

  test("stamps both tiers into one customInstructions section, global first", async () => {
    await db
      .updateTable("users",)
      .set({ settings: JSON.stringify({ customInstructions: "ACCOUNT-STEER", },), },)
      .where("id", "=", userId,)
      .execute();

    await db
      .updateTable("chats",)
      .set({ custom_instructions: "STORY-STEER", },)
      .where("id", "=", chatId,)
      .execute();

    const assembled = await assembleCi();
    const ciMsg = assembled.messages.find((m,) => m.content.includes("custom_instructions",));
    expect(ciMsg,).toBeDefined();
    expect(assembled.sections.some((s,) => s.name === "customInstructions" && !s.dropped),).toBe(true,);
    const content = String(ciMsg?.content,);
    expect(content,).toContain("ACCOUNT-STEER",);
    expect(content,).toContain("STORY-STEER",);
    expect(content.indexOf("ACCOUNT-STEER",),).toBeLessThan(content.indexOf("STORY-STEER",),);
  });

  test("stays inert when neither tier is set", async () => {
    await db
      .updateTable("users",)
      .set({ settings: JSON.stringify({},), },)
      .where("id", "=", userId,)
      .execute();

    await db
      .updateTable("chats",)
      .set({ custom_instructions: null, },)
      .where("id", "=", chatId,)
      .execute();

    const assembled = await assembleCi();
    expect(assembled.messages.some((m,) => m.content.includes("custom_instructions",)),).toBe(false,);
  });

  test("story tier alone fires without an account setting", async () => {
    await db
      .updateTable("chats",)
      .set({ custom_instructions: "STORY-ONLY", },)
      .where("id", "=", chatId,)
      .execute();

    const assembled = await assembleCi();
    const ciMsg = assembled.messages.find((m,) => m.content.includes("STORY-ONLY",));
    expect(ciMsg,).toBeDefined();
    expect(String(ciMsg?.content,),).not.toContain("ACCOUNT-STEER",);
  });
});

describe("prompt section cache order", () => {
  test("classifies history, live context, and stable instructions into separate cache bands", () => {
    expect(cacheBandForSection("system",),).toBe("stable",);
    expect(cacheBandForSection("chatHistory",),).toBe("conversation",);
    expect(cacheBandForSection("lore",),).toBe("volatile",);
    expect(cacheBandForSection("dynamicContext",),).toBe("volatile",);
    expect(cacheBandForSection("postHistory",),).toBe("volatile",);
    expect(cacheBandForSection("memories",),).toBe("volatile",);
    expect(cacheBandForSection("events",),).toBe("volatile",);
    expect(cacheBandForSection("travelPrompts",),).toBe("volatile",);
  });

  test("every registered section is covered by PRIORITY and SECTION_LOSSLESSNESS", () => {
    for (const section of PROMPT_SECTIONS) {
      expect(PRIORITY[section.name as keyof typeof PRIORITY],).toBeDefined();
      expect(
        SECTION_LOSSLESSNESS[section.name as keyof typeof SECTION_LOSSLESSNESS],
      ).toBeDefined();
    }
  });

  test("volatile sections follow chat history and precede post-history", () => {
    const names = PROMPT_SECTIONS.map((section,) => section.name);
    const historyIndex = names.indexOf("chatHistory",);
    const postHistoryIndex = names.indexOf("postHistory",);

    expect(names.indexOf("examples",),).toBeLessThan(historyIndex,);
    for (const name of ["dynamicContext", "recentEvents", "interactionContext",]) {
      expect(names.indexOf(name,),).toBeGreaterThan(historyIndex,);
      expect(names.indexOf(name,),).toBeLessThan(postHistoryIndex,);
    }
  });
});

describe("PromptAssembler post-history position", () => {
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
    await insertUsers(db, "tester-post", "Tester", { id: userId, } as never,);
    await insertActors(
      db,
      "Alice",
      {
        id: actorId,
        user_id: userId,
        post_history_instructions: "Always respond in character.",
      } as never,
    );

    await insertChats(db, "Post-history chat", userId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, actorId,);
    // Seed chat history — confirmed, visible messages. Order matters:
    // `chatHistorySection` reads ascending by created_at and emits the
    // user/assistant roles. After the fix, the post-history `<user>`
    // message must appear AFTER every one of these.
    const confirmed = MessageStatus.Confirmed;
    const visible = MessageVisibility.Visible;
    await insertMessages(db, chatId, actorId, MessageRole.User, "first user turn", {
      status: confirmed,
      visibility: visible,
      created_at: "2025-01-01T00:00:00.000Z",
    },);

    await insertMessages(db, chatId, actorId, MessageRole.Assistant, "first assistant turn", {
      status: confirmed,
      visibility: visible,
      created_at: "2025-01-01T00:00:01.000Z",
    },);

    await insertMessages(db, chatId, actorId, MessageRole.User, "second user turn", {
      status: confirmed,
      visibility: visible,
      created_at: "2025-01-01T00:00:02.000Z",
    },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("post-history section lands AFTER every chat-history message in the assembled prompt", async () => {
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId, modelId: "mock", },);

    // The post-history message is wrapped with the `<post_history>` tag and
    // emitted as `role: "user"` — locate it by its unique marker.
    const postHistoryIdx = assembled.messages.findIndex(
      (m,) => typeof m.content === "string" && m.content.includes("<post_history>",),
    );

    expect(postHistoryIdx,).toBeGreaterThanOrEqual(0,);

    // The chat-history content must appear in the assembled prompt.
    expect(assembled.messages.some((m,) => m.content === "first user turn"),).toBe(true,);
    expect(assembled.messages.some((m,) => m.content === "first assistant turn"),).toBe(true,);
    expect(assembled.messages.some((m,) => m.content === "second user turn"),).toBe(true,);

    // Every chat-history message index must precede the post-history index —
    // i.e. the post-history section sits at the END of the assembled prompt,
    // not at the front. This is the regression guard for BUG-post-history-
    // instruction-relocated-to-front-not-after-histor.
    for (const needle of ["first user turn", "first assistant turn", "second user turn",]) {
      const idx = assembled.messages.findIndex((m,) => m.content === needle);
      expect(idx,).toBeGreaterThanOrEqual(0,);
      expect(idx,).toBeLessThan(postHistoryIdx,);
    }

    const dynamicContextIdx = assembled.messages.findIndex(
      (m,) => typeof m.content === "string" && m.content.includes("[Current date:",),
    );

    expect(dynamicContextIdx,).toBeGreaterThanOrEqual(0,);
    for (const needle of ["first user turn", "first assistant turn", "second user turn",]) {
      const idx = assembled.messages.findIndex((m,) => m.content === needle);
      expect(idx,).toBeLessThan(dynamicContextIdx,);
    }

    expect(dynamicContextIdx,).toBeLessThan(postHistoryIdx,);

    // The post-history message must be the last message in the assembled
    // prompt — there are no trailing sections after it.
    expect(postHistoryIdx,).toBe(assembled.messages.length - 1,);

    for (const needle of ["first user turn", "first assistant turn", "second user turn",]) {
      expect(assembled.messages.find((m,) => m.content === needle)?.cacheBand,).toBe("conversation",);
    }

    expect(assembled.messages[dynamicContextIdx]?.cacheBand,).toBe("volatile",);
    expect(assembled.messages[postHistoryIdx]?.cacheBand,).toBe("volatile",);
    expect(assembled.messages.find((m,) => m.role === "system")?.cacheBand,).toBe("stable",);
  });
});

describe("PromptAssembler coordination-purpose exclusion", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let userId: string;
  let actorId: string;
  let coordChatId: string;
  let mainChatId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    userId = uid();
    actorId = uid();
    coordChatId = uid();
    mainChatId = uid();
    await insertUsers(db, "tester-coord", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "Coordination chat", userId, { id: coordChatId, purpose: "coordination", },);
    await insertChats(db, "Main chat", userId, { id: mainChatId, purpose: "main", },);
    await insertChatParticipants(db, coordChatId, actorId,);
    await insertChatParticipants(db, mainChatId, actorId,);
    const confirmed = MessageStatus.Confirmed;
    const visible = MessageVisibility.Visible;
    await insertMessages(db, coordChatId, actorId, MessageRole.User, "coordination-ooc-marker", {
      status: confirmed,
      visibility: visible,
    },);

    await insertMessages(db, mainChatId, actorId, MessageRole.User, "main-chat-marker", {
      status: confirmed,
      visibility: visible,
    },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("a coordination-purpose chat contributes no message to the assembled prompt", async () => {
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId: coordChatId, modelId: "mock", },);

    expect(assembled.messages.some((m,) => m.content.includes("coordination-ooc-marker",)),).toBe(false,);
    expect(assembled.sections.some((s,) => s.name === "chatHistory"),).toBe(false,);
  });

  test("a normal chat is unaffected", async () => {
    const assembler = new PromptAssembler(db,);
    const assembled = await assembler.assemble({ actorId, chatId: mainChatId, modelId: "mock", },);

    expect(assembled.messages.some((m,) => m.content.includes("main-chat-marker",)),).toBe(true,);
  });
});

describe("PromptAssembler plugin prompt interceptors", () => {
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
    await insertUsers(db, "tester-plugin-prompt", "Tester", { id: userId, } as never,);
    await insertActors(db, "Alice", { id: actorId, user_id: userId, } as never,);
    await insertChats(db, "Plugin prompt chat", userId, { id: chatId, },);
    await insertChatParticipants(db, chatId, actorId,);
    registry.register({
      manifest: { name: "core", version: "1.0.0", description: "test", author: "test", },
      origin: "core",
      directory: "/tmp/core",
    },);

    registry.addPromptInterceptors("core", [{ name: "greet", handler: async () => "PLUGIN-HELLO", },],);
  },);

  afterAll(async () => {
    registry.unregisterAll();
    await db.destroy();
    sqlite.close();
  },);

  test("pluginPrompt section is assembled, reported and budgeted", async () => {
    const assembled = await new PromptAssembler(db,).assemble({ actorId, chatId, modelId: "mock", },);

    const report = assembled.sections.find((s,) => s.name === "pluginPrompt");
    expect(report,).toBeDefined();
    expect(report!.tokens,).toBeGreaterThan(0,);
    expect(assembled.messages.some((m,) => m.content.includes("PLUGIN-HELLO",)),).toBe(true,);
  });
});
