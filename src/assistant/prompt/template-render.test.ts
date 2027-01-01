// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Unit tests for LLM prompt-template rendering (FEAT-065-LLM): static
 * sections, variable substitution, enabled filtering, system prompt pick,
 * and priority-based token-budget trimming.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, MessageStatus, MessageVisibility, } from "../../db/enums";
import { LoreEntryStatus, LorePosition, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import type { LlmTemplatePayload, } from "../../generation/template-types";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertMessages,
  insertUsers,
  insertWorldLoreEntries,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { createAssemblyGate, } from "./carriage-isolation";
import { findLlmTemplatePreset, } from "./presets";
import { assembleFromTemplate, } from "./template-render";
import type { AssembleContext, } from "./types";

/**
 * Static-only assembly context: no DB reads (userId empty) and no built-in
 * section references, so sections render purely from `content`.
 */
function makeCtx(tokenBudget: number,): AssembleContext {
  return {
    db: null as unknown as Kysely<DB>,
    actor: {
      id: "actor-1",
      display_name: "Seraphine",
      system_prompt: null,
      description: "desc",
      personality: null,
      scenario: null,
      post_history_instructions: null,
      mes_example: null,
      agent_role: null,
      settings: null,
    },
    chat: {
      id: "chat-1",
      mode: "chat",
      world_id: null,
      current_location_id: null,
    },
    params: { chatId: "chat-1", actorId: "actor-1", userId: "", modelId: "test-model", },
    isStory: false,
    tokenBudget,
  };
}

describe("assembleFromTemplate", () => {
  test("renders enabled static sections in order with variable substitution", async () => {
    const payload: LlmTemplatePayload = {
      sections: [
        { identifier: "", role: "system", content: "You are {{charName}}.", enabled: true, priority: 3, },
        { identifier: "", role: "user", content: "Hello", enabled: true, priority: 1, },
        { identifier: "", role: "assistant", content: "Hidden", enabled: false, priority: 1, },
      ],
    };

    const res = await assembleFromTemplate(makeCtx(10_000,), payload,);
    expect(res.messages.map((m,) => `${m.role}:${m.content}`),).toEqual(
      ["system:You are Seraphine.", "user:Hello",],
    );

    expect(res.systemPrompt,).toBe("You are Seraphine.",);
    expect(res.tokenCount,).toBeGreaterThan(0,);
    expect(res.sections.every((s,) => !s.dropped),).toBe(true,);
  });

  test("surfaces the lore scan trace collected on ctx (template-path residual)", async () => {
    const payload: LlmTemplatePayload = {
      sections: [
        { identifier: "", role: "user", content: "Hello", enabled: true, priority: 1, },
      ],
    };

    const ctx = makeCtx(10_000,);
    ctx.loreTrace = [{ entryId: "e1", reason: "admitted", matched: 2, },];
    const res = await assembleFromTemplate(ctx, payload,);
    expect(res.loreTrace,).toEqual([{ entryId: "e1", reason: "admitted", matched: 2, },],);

    const bare = await assembleFromTemplate(makeCtx(10_000,), payload,);
    expect(bare.loreTrace,).toBeUndefined();
  });

  test("drops low-priority sections over budget", async () => {
    const long = "x".repeat(600,);
    const payload: LlmTemplatePayload = {
      sections: [
        { identifier: "", role: "system", content: "core", enabled: true, priority: 0, },
        { identifier: "", role: "user", content: long, enabled: true, priority: 3, },
      ],
    };

    const res = await assembleFromTemplate(makeCtx(50,), payload,);
    expect(res.sections.some((s,) => s.dropped),).toBe(true,);
    expect(res.sections.find((s,) => s.name === "custom:0")?.dropped,).toBe(false,);
    expect(res.tokenCount,).toBeLessThanOrEqual(50,);
  });

  test("reports linked-but-unknown builtin identifiers as static content", async () => {
    const payload: LlmTemplatePayload = {
      sections: [
        { identifier: "noSuchBuiltin", role: "system", content: "fallback", enabled: true, priority: 1, },
      ],
    };

    const res = await assembleFromTemplate(makeCtx(10_000,), payload,);
    expect(res.messages[0]?.content,).toBe("fallback",);
  });

  test("linked builtin identifier splices the section build output", async () => {
    const payload: LlmTemplatePayload = {
      sections: [
        { identifier: "customInstructions", role: "system", content: "ignored", enabled: true, priority: 1, },
      ],
    };

    const ctx = makeCtx(10_000,);
    ctx.userCustomInstructions = "always write tersely";
    const res = await assembleFromTemplate(ctx, payload,);
    expect(res.messages,).toHaveLength(1,);
    expect(res.messages[0]?.role,).toBe("system",);
    expect(String(res.messages[0]?.content ?? "",),).toContain("always write tersely",);
  });

  test("{{alias}} and {{builtin}} in static content expand to the built section", async () => {
    const payload: LlmTemplatePayload = {
      sections: [
        {
          identifier: "",
          role: "system",
          content: "A:{{systemPrompt}} B:{{system}}",
          enabled: true,
          priority: 1,
        },
      ],
    };

    const ctx = makeCtx(10_000,);
    ctx.actor.system_prompt = "Be kind.";
    const res = await assembleFromTemplate(ctx, payload,);
    expect(res.messages[0]?.content,).toBe("A:Be kind. B:Be kind.",);
  });

  test("classifies static sections embedding volatile builtins as volatile", async () => {
    const res = await assembleFromTemplate(makeCtx(10_000,), {
      sections: [
        { identifier: "", role: "user", content: "Tail: {{postHistory}}", enabled: true, priority: 1, },
      ],
    },);

    expect(res.messages[0]?.cacheBand,).toBe("volatile",);
  });

  test("resolveScalarVars: persona identity feeds userName/userDescription", async () => {
    const { createTestDb, } = await import("../../test-utils/create-test-db");
    const { insertActors, insertChatParticipants, insertChats, insertPersonas, insertUsers, } = await import(
      "../../test-utils/insert-helpers"
    );

    const { uid, } = await import("../../utils");
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = uid();
      await insertUsers(db, `u-${userId}`, "U", { id: userId, } as never,);
      await insertActors(db, "U", { id: userId as never, user_id: userId, owner_id: userId, },);
      await insertActors(db, "Heroine", { description: "Brave knight.", },);
      const actor = await db.selectFrom("actors",).select(["id",],).where("display_name", "=", "Heroine",)
        .executeTakeFirstOrThrow();

      const chatId = uid();
      await insertChats(db, "C", userId, { id: chatId, } as never,);
      await insertChatParticipants(db, chatId, userId,);
      await insertPersonas(db, userId, "Scholar", { description: "Quiet scholar.", },);
      const persona = await db.selectFrom("personas",).select(["id",],).where("user_id", "=", userId,)
        .executeTakeFirstOrThrow();

      await db.updateTable("chat_participants",).set({ persona_id: persona.id, },)
        .where("chat_id", "=", chatId,).where("actor_id", "=", userId,).execute();

      const ctx = makeCtx(10_000,);
      ctx.db = db;
      ctx.params = { chatId, actorId: actor.id, userId, modelId: "test-model", };
      const res = await assembleFromTemplate(ctx, {
        sections: [{
          identifier: "",
          role: "system",
          content: "{{userName}}|{{userDescription}}",
          enabled: true,
          priority: 1,
        },],
      },);

      expect(res.messages[0]?.content,).toBe("Scholar|Quiet scholar.",);
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("assembleWithTemplate: chat override resolves an owned LLM row", async () => {
    const { createTestDb, } = await import("../../test-utils/create-test-db");
    const { insertActors, insertChats, insertUsers, } = await import("../../test-utils/insert-helpers");
    const { createTemplate, } = await import("../../generation/template-service/crud");
    const { assembleWithTemplate, } = await import("./template-render");
    const { uid, } = await import("../../utils");
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = uid();
      await insertUsers(db, `u-${userId}`, "U", { id: userId, } as never,);
      await insertActors(db, "Heroine", {
        id: uid() as never,
        description: "Brave knight.",
        system_prompt: "Actor prompt.",
      },);

      const actor = await db.selectFrom("actors",).select(["id", "display_name",],).where(
        "display_name",
        "=",
        "Heroine",
      )
        .executeTakeFirstOrThrow();

      const row = await createTemplate(db, userId, {
        name: "Row",
        modality: "llm",
        payload: { sections: [{ identifier: "system", role: "system", content: "", enabled: true, priority: 0, },], },
      },);

      const chatId = uid();
      await insertChats(db, "C", userId, { id: chatId, } as never,);
      const ctx = makeCtx(10_000,);
      ctx.db = db;
      ctx.actor.display_name = actor.display_name;
      ctx.actor.id = actor.id;
      ctx.actor.system_prompt = "Actor prompt.";
      ctx.actor.description = "Brave knight.";
      ctx.chat.id = chatId;
      ctx.params = { chatId, actorId: actor.id, userId, modelId: "test-model", };
      const res = await assembleWithTemplate(db, ctx, row.id, userId,);
      expect(res?.messages[0]?.content,).toContain("Actor prompt.",);
      expect(await assembleWithTemplate(db, ctx, "tmpl-missing", userId,),).toBeNull();
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("leaves unknown tokens unchanged", async () => {
    const res = await assembleFromTemplate(makeCtx(10_000,), {
      sections: [{ identifier: "", role: "system", content: "{{unknownToken}} stays", enabled: true, priority: 1, },],
    },);

    expect(res.messages[0]?.content,).toBe("{{unknownToken}} stays",);
  });

  test("{{summary}} renders empty/stable until compactor summary is threaded (Pyre #6)", async () => {
    const res = await assembleFromTemplate(makeCtx(10_000,), {
      sections: [{ identifier: "", role: "system", content: "recap:[{{summary}}]", enabled: true, priority: 1, },],
    },);

    expect(res.messages[0]?.content,).toBe("recap:[]",);
  });

  test("matches token names exactly — inner whitespace stays literal", async () => {
    const res = await assembleFromTemplate(makeCtx(10_000,), {
      sections: [{ identifier: "", role: "system", content: "{{ charName }} stays", enabled: true, priority: 1, },],
    },);

    expect(res.messages[0]?.content,).toBe("{{ charName }} stays",);
  });

  test("inserts replacement-pattern scalar values verbatim", async () => {
    const ctx = makeCtx(10_000,);
    ctx.actor.display_name = "$& $' $$";
    const res = await assembleFromTemplate(ctx, {
      sections: [{ identifier: "", role: "system", content: "voice: {{charName}}", enabled: true, priority: 1, },],
    },);

    expect(res.messages[0]?.content,).toBe("voice: $& $' $$",);
  });

  test("expands a builtin reference carried in a scalar value", async () => {
    const ctx = makeCtx(10_000,);
    ctx.actor.description = "friend of {{userName}}";
    const res = await assembleFromTemplate(ctx, {
      sections: [{ identifier: "", role: "system", content: "{{charDescription}}", enabled: true, priority: 1, },],
    },);

    // userName is empty without a participant row; the token still consumes.
    expect(res.messages[0]?.content,).toBe("friend of ",);
  });

  test("Story GM preset keeps volatile context after history as user messages", () => {
    const preset = findLlmTemplatePreset("preset-story-gm",);
    expect(preset,).toBeDefined();

    const sections = preset!.sections;
    const identifiers = sections.map((section,) => section.identifier);
    const historyIndex = identifiers.indexOf("chatHistory",);
    for (const identifier of ["dynamicContext", "recentEvents",]) {
      expect(identifiers.indexOf(identifier,),).toBeGreaterThan(historyIndex,);
      expect(sections.find((section,) => section.identifier === identifier)?.role,).toBe("user",);
    }
  });

  test("Story GM (RPG) preset injects seeded world bible + lore, audience-gated", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = uid();
      const actorId = uid();
      const chatId = uid();
      await insertUsers(db, `u-${userId}`, "U", { id: userId, } as never,);
      await insertActors(db, "Hero", { id: actorId as never, },);
      await insertWorlds(db, userId, "Bible World",);
      const world = await db.selectFrom("worlds",).select(["id",],).limit(1,).executeTakeFirstOrThrow();
      await db.updateTable("worlds",).set({ description: "WORLD_DESC_SENTINEL", lore: "WORLD_LORE_SENTINEL", },)
        .where("id", "=", world.id,).execute();

      await insertWorldLoreEntries(db, world.id, "PUBLIC_LORE_SENTINEL", {
        enabled: LoreEntryStatus.Enabled,
        constant: 1,
        position: LorePosition.BeforeChar,
        cooldown_seconds: 0,
      },);

      await insertWorldLoreEntries(db, world.id, "DARK_ELF_ONLY_SENTINEL", {
        audience_scope: JSON.stringify({ subject: { kind: "race", race: "dark elf", }, },),
        enabled: LoreEntryStatus.Enabled,
        constant: 1,
        position: LorePosition.BeforeChar,
        cooldown_seconds: 0,
      },);

      const preset = findLlmTemplatePreset("preset-story-gm",)!;
      const ctx = makeCtx(10_000,);
      ctx.db = db;
      ctx.actor.id = actorId;
      ctx.chat.id = chatId;
      ctx.chat.world_id = world.id;
      ctx.isStory = true;
      ctx.params.actorId = actorId;
      ctx.params.chatId = chatId;
      ctx.params.selectiveKeys = [];

      const res = await assembleFromTemplate(ctx, { sections: preset.sections, },);
      const text = res.messages.map((m,) => m.content).join("\n",);
      expect(text,).toContain("WORLD_DESC_SENTINEL",);
      expect(text,).toContain("WORLD_LORE_SENTINEL",);
      expect(text,).toContain("PUBLIC_LORE_SENTINEL",);
      // Human speaker (no species trait): race-scoped entry stays out.
      expect(text,).not.toContain("DARK_ELF_ONLY_SENTINEL",);
    } finally {
      sqlite.close();
    }
  });

  test("trims oldest chatHistory turns when linked chatHistory exceeds budget", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = uid();
      const actorId = uid();
      const chatId = uid();
      await insertUsers(db, `u-${userId}`, "U", { id: userId, } as never,);
      await insertActors(db, "Heroine", { id: actorId as never, },);
      await insertChats(db, "C", userId, { id: chatId, } as never,);

      // 4 turns of ~50 tokens each (~200 chars); deterministic id order.
      const turns = [
        { id: "msg-1", role: MessageRole.User, content: `turn-1 ${"a".repeat(190,)}`, },
        { id: "msg-2", role: MessageRole.Assistant, content: `turn-2 ${"b".repeat(190,)}`, },
        { id: "msg-3", role: MessageRole.User, content: `turn-3 ${"c".repeat(190,)}`, },
        { id: "msg-4", role: MessageRole.Assistant, content: `turn-4 ${"d".repeat(190,)}`, },
      ];

      // chatHistory only reads Confirmed turns, ordered by created_at.
      for (const [i, turn,] of turns.entries()) {
        await insertMessages(db, chatId, actorId, turn.role, turn.content, {
          id: turn.id,
          status: MessageStatus.Confirmed,
          visibility: MessageVisibility.Visible,
          created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, i,),).toISOString(),
        },);
      }

      const ctx = makeCtx(120,);
      ctx.db = db;
      ctx.chat.id = chatId;
      ctx.actor.id = actorId;
      ctx.params = { chatId, actorId, userId, modelId: "test-model", };

      const res = await assembleFromTemplate(ctx, {
        sections: [
          { identifier: "", role: "system", content: "core", enabled: true, priority: 0, },
          { identifier: "chatHistory", role: "user", content: "", enabled: true, priority: 0, },
        ],
      },);

      expect(res.tokenCount,).toBeLessThanOrEqual(120,);
      const keptContents = res.messages.map((m,) => m.content);
      expect(keptContents.some((c,) => c.includes("turn-1",)),).toBe(false,);
      expect(keptContents.some((c,) => c.includes("turn-4",)),).toBe(true,);

      const droppedHistoryCount = res.sections.filter((s,) => s.name === "chatHistory" && s.dropped).length;
      expect(droppedHistoryCount,).toBeGreaterThan(0,);
      expect(res.compression?.droppedSections,).toEqual(
        Array.from({ length: droppedHistoryCount, }, () => "chatHistory",),
      );

      expect(res.compression?.droppedTokens,).toBeGreaterThan(0,);
      expect(res.compression?.compacted,).toBe(false,);
      expect(res.compression?.compactedTokens,).toBe(0,);
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("reports compression metadata when a droppable custom section exceeds budget", async () => {
    const long = "x".repeat(600,);
    const payload: LlmTemplatePayload = {
      sections: [
        { identifier: "", role: "system", content: "core", enabled: true, priority: 0, },
        { identifier: "", role: "user", content: long, enabled: true, priority: 3, },
      ],
    };

    const res = await assembleFromTemplate(makeCtx(50,), payload,);
    const dropped = res.sections.find((s,) => s.name === "custom:1");
    expect(dropped?.dropped,).toBe(true,);
    expect(res.compression,).toEqual({
      droppedTokens: dropped!.tokens,
      droppedSections: ["custom:1",],
      compacted: false,
      compactedTokens: 0,
    },);
  });

  test("reports zero compression metadata when template is under budget", async () => {
    const res = await assembleFromTemplate(makeCtx(10_000,), {
      sections: [
        { identifier: "", role: "system", content: "core", enabled: true, priority: 0, },
        { identifier: "", role: "user", content: "hello", enabled: true, priority: 1, },
      ],
    },);

    expect(res.compression,).toEqual({
      droppedTokens: 0,
      droppedSections: [],
      compacted: false,
      compactedTokens: 0,
    },);
  });

  test("returns injectables report when ctx.injectables is set and omits it when unset", async () => {
    const payload: LlmTemplatePayload = {
      sections: [{ identifier: "", role: "system", content: "core", enabled: true, priority: 0, },],
    };

    const withoutGate = await assembleFromTemplate(makeCtx(10_000,), payload,);
    expect("injectables" in withoutGate,).toBe(false,);

    const ctx = makeCtx(10_000,);
    ctx.injectables = createAssemblyGate("player",);
    const withGate = await assembleFromTemplate(ctx, payload,);
    expect(withGate.injectables,).toEqual(ctx.injectables.report(),);
  });
});
