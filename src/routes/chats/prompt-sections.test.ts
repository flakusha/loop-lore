// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import {
  loadPromptSectionMetrics,
  PromptSectionActorNotFoundError,
} from "../../assistant/prompt-section-metrics";
import { wrapSection, } from "../../assistant/xml-utils";
import { loadConfig, } from "../../config/load";
import { ModelRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { DEFAULT_CONTEXT_WINDOW, } from "../../generation/context-window-config";
import { createLogger, } from "../../logger";
import { resolveSystemPrompt, } from "../../prompts";
import { buildTaskClarification, } from "../../prompts/task-clarification";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertMessages,
  insertModelCapabilities,
  insertModelRoleOverrides,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { promptSectionsRoutes, } from "./prompt-sections";

interface PromptSectionMetric {
  name: string;
  chars: number;
  tokens: number;
  dropped: boolean;
}

interface PromptSectionMetrics {
  sections: PromptSectionMetric[];
  total: number;
  budget: number;
}

const SECRET_SYSTEM = "TOP_SECRET_SYSTEM_PROMPT_CONTENT_W11";
const SECRET_MESSAGE = "TOP_SECRET_CHAT_MESSAGE_CONTENT_W11";
const SECRET_EXAMPLE = "TOP_SECRET_EXAMPLE_CONTENT_W11";

function makeApp(
  db: Kysely<DB>,
  userId: string | null,
  userRole: string | null = "user",
  config = loadConfig(),
) {
  return new Elysia({ name: "test-prompt-sections", },)
    .derive(() => ({ userId, userRole, }))
    .use(promptSectionsRoutes({ database: db, config, },),);
}

async function seedUserWithActor(
  db: Kysely<DB>,
  displayName = "Test User",
): Promise<string> {
  const userId = uid();
  await insertUsers(db, `u-${userId}`, displayName, { id: userId, } as never,);
  await insertActors(db, `${displayName} Actor`, {
    id: userId,
    user_id: userId,
    owner_id: userId,
    actor_type: "user",
  } as never,);

  return userId;
}

function requireSection(body: PromptSectionMetrics, name: string,): PromptSectionMetric {
  const section = body.sections.find((item,) => item.name === name);
  expect(section,).toBeDefined();
  return section!;
}

function expectedStoryTaskChars(action: string,): number {
  const content = buildTaskClarification({
    task: "gm-decision",
    action,
    chatMode: "story",
    gmName: "Actor B",
  },);

  return wrapSection("task", content,).length;
}

describe("promptSectionsRoutes — GET /api/chats/:id/prompt-sections", () => {
  test("loadPromptSectionMetrics rejects an explicit non-participant actor", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const chatId = uid();
    await insertChats(db, "Direct Metrics Chat", ownerId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner" as never, },);

    await expect(
      loadPromptSectionMetrics(db, loadConfig(), chatId, ownerId, { actorId: uid(), },),
    ).rejects.toBeInstanceOf(PromptSectionActorNotFoundError,);

    await db.destroy();
  });

  test("401 when no userId is derived", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const chatId = uid();
    await insertChats(db, "Test Chat", ownerId, { id: chatId, } as never,);

    const res = await makeApp(db, null,).handle(
      new Request(`http://localhost/api/chats/${chatId}/prompt-sections`,),
    );

    expect(res.status,).toBe(401,);

    await db.destroy();
  });

  test("404 when requester is not a chat member", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const outsiderId = await seedUserWithActor(db, "Outsider",);
    const chatId = uid();
    await insertChats(db, "Private Chat", ownerId, { id: chatId, } as never,);

    const res = await makeApp(db, outsiderId,).handle(
      new Request(`http://localhost/api/chats/${chatId}/prompt-sections`,),
    );

    expect(res.status,).toBe(404,);

    await db.destroy();
  });

  test("404 when chat does not exist", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const userId = await seedUserWithActor(db,);

    const res = await makeApp(db, userId,).handle(
      new Request(`http://localhost/api/chats/${uid()}/prompt-sections`,),
    );

    expect(res.status,).toBe(404,);

    await db.destroy();
  });

  test("404 when chat id is missing from the path", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const userId = await seedUserWithActor(db,);

    const res = await makeApp(db, userId,).handle(
      new Request("http://localhost/api/chats//prompt-sections",),
    );

    expect(res.status,).toBe(404,);

    await db.destroy();
  });

  test("member gets section metrics + main-model registry budget without prompt contents or writes", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const memberId = await seedUserWithActor(db, "Member",);
    const characterId = await insertActors(db, "Hero", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: SECRET_SYSTEM,
      mes_example: `<START>assistant: ${SECRET_EXAMPLE}`,
    } as never,);

    const now = new Date().toISOString();
    await insertModelCapabilities(db, "role-provider", "role-model", now, now, now, {
      context_window: 4096,
    },);

    await insertModelRoleOverrides(db, "role-provider", "role-model", {
      role: ModelRole.Main,
    },);

    const chatId = uid();
    await insertChats(db, "Metrics Chat", ownerId, {
      id: chatId,
      mode: "direct",
      context_max_tokens: 2048,
    } as never,);

    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, chatId, memberId, { role_in_chat: "member" as never, },);
    await insertChatParticipants(db, chatId, characterId, { role_in_chat: "character" as never, },);
    await insertMessages(db, chatId, ownerId, "user", SECRET_MESSAGE, {
      status: "confirmed",
      visibility: "visible",
    },);

    const app = makeApp(db, memberId, "user",);
    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/prompt-sections`,),);
    expect(res.status,).toBe(200,);

    const text = await res.text();
    expect(text.includes(SECRET_SYSTEM,),).toBe(false,);
    expect(text.includes(SECRET_MESSAGE,),).toBe(false,);
    expect(text.includes(SECRET_EXAMPLE,),).toBe(false,);

    const body = JSON.parse(text,) as PromptSectionMetrics;
    expect(Object.keys(body,).sort(),).toEqual(["budget", "meta", "sections", "total",],);
    expect(body.budget,).toBe(4096,);
    expect(typeof body.total,).toBe("number",);
    expect(body.sections.length,).toBeGreaterThan(0,);
    const names = body.sections.map((section,) => section.name);
    expect(names.includes("system",),).toBe(true,);
    expect(names.includes("chatHistory",),).toBe(true,);
    expect(names.includes("taskClarification",),).toBe(true,);
    expect(names.includes("examples",),).toBe(false,);
    expect(names.includes("groupParticipants",),).toBe(false,);
    for (const section of body.sections) {
      expect(Object.keys(section,).sort(),).toEqual(["chars", "dropped", "name", "tokens",],);
      expect(typeof section.name,).toBe("string",);
      expect(typeof section.chars,).toBe("number",);
      expect(typeof section.tokens,).toBe("number",);
      expect(typeof section.dropped,).toBe("boolean",);
    }

    const messageCount = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messageCount.length,).toBe(1,);

    await db.destroy();
  });

  test("empty chat (no character actor) returns empty sections and default budget", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const chatId = uid();
    await insertChats(db, "Empty Chat", ownerId, {
      id: chatId,
      context_max_tokens: 1024,
    } as never,);

    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner" as never, },);

    const res = await makeApp(db, ownerId,).handle(
      new Request(`http://localhost/api/chats/${chatId}/prompt-sections`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as PromptSectionMetrics;
    expect(body.sections,).toEqual([],);
    expect(body.total,).toBe(0,);
    expect(body.budget,).toBe(DEFAULT_CONTEXT_WINDOW.maxContextTokens,);

    await db.destroy();
  });

  test("system section uses the interactive registry fallback when no explicit prompt exists", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const characterId = await insertActors(db, "Blank Hero", {
      actor_type: "character",
      owner_id: ownerId,
    } as never,);

    const chatId = uid();
    await insertChats(db, "Fallback Chat", ownerId, {
      id: chatId,
      type: "direct",
      mode: "direct",
    } as never,);

    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, chatId, characterId, { role_in_chat: "character" as never, },);

    const config = loadConfig();
    const body = await loadPromptSectionMetrics(db, config, chatId, ownerId,);

    expect(requireSection(body, "system",).chars,).toBe(
      resolveSystemPrompt(config.templates?.llm, "assistant",).length,
    );

    await db.destroy();
  });

  test("explicit actorId is validated and selects that actor's prompt", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const promptA = "ACTOR_A_PROMPT_".repeat(8,);
    const promptB = "ACTOR_B_PROMPT";
    const actorA = await insertActors(db, "Actor A", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: promptA,
    } as never,);

    const actorB = await insertActors(db, "Actor B", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: promptB,
    } as never,);

    const outsiderActor = await insertActors(db, "Outsider Actor", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: "OUTSIDER_PROMPT",
    } as never,);

    const chatId = uid();
    await insertChats(db, "Multi Actor Chat", ownerId, {
      id: chatId,
      type: "direct",
      mode: "direct",
    } as never,);

    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, chatId, actorA, { role_in_chat: "character" as never, },);
    await insertChatParticipants(db, chatId, actorB, { role_in_chat: "character" as never, },);

    const app = makeApp(db, ownerId,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/prompt-sections?actorId=${actorB}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as PromptSectionMetrics;
    expect(requireSection(body, "system",).chars,).toBe(promptB.length,);
    expect(body.sections.some((section,) => section.name === "groupParticipants"),).toBe(false,);

    const denied = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/prompt-sections?actorId=${outsiderActor}`,),
    );

    expect(denied.status,).toBe(404,);

    const invalid = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/prompt-sections?actorId=`,),
    );

    expect(invalid.status,).toBe(422,);

    await db.destroy();
  });

  test("GM assistantRole uses the GM config prompt and explicit model pins set registry budget", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const characterId = await insertActors(db, "Hero", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: SECRET_SYSTEM,
    } as never,);

    const gmPrompt = "GM_ROLE_SYSTEM_PROMPT_W11";
    const now = new Date().toISOString();
    await insertModelCapabilities(db, "pin-provider", "pin-model", now, now, now, {
      context_window: 12345,
    },);

    const chatId = uid();
    await insertChats(db, "GM Chat", ownerId, {
      id: chatId,
      type: "direct",
      mode: "direct",
      gm_config: JSON.stringify({ assistantRole: "gm", },),
      context_max_tokens: 2048,
    } as never,);

    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, chatId, characterId, { role_in_chat: "character" as never, },);

    const baseConfig = loadConfig();
    const config: typeof baseConfig = {
      ...baseConfig,
      templates: {
        ...baseConfig.templates,
        llm: {
          ...baseConfig.templates?.llm,
          systemPrompts: {
            ...baseConfig.templates?.llm?.systemPrompts,
            gm: gmPrompt,
          },
        },
      },
    };

    const res = await makeApp(db, ownerId, "user", config,).handle(
      new Request(
        `http://localhost/api/chats/${chatId}/prompt-sections?provider=pin-provider&modelId=pin-model`,
      ),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as PromptSectionMetrics;
    expect(body.budget,).toBe(12345,);
    expect(requireSection(body, "system",).chars,).toBe(gmPrompt.length,);

    await db.destroy();
  });

  test("group chats include other participants; story chats use story GM prompt", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    const ownerId = await seedUserWithActor(db, "Owner",);
    const promptB = "GROUP_ACTOR_B_PROMPT";
    const actorA = await insertActors(db, "Actor A", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: "ACTOR_A_PROMPT",
      description: "First participant",
    } as never,);

    const actorB = await insertActors(db, "Actor B", {
      actor_type: "character",
      owner_id: ownerId,
      system_prompt: promptB,
    } as never,);

    const groupChatId = uid();
    await insertChats(db, "Group Chat", ownerId, {
      id: groupChatId,
      type: "group",
      mode: "group",
    } as never,);

    await insertChatParticipants(db, groupChatId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, groupChatId, actorA, { role_in_chat: "character" as never, },);
    await insertChatParticipants(db, groupChatId, actorB, { role_in_chat: "character" as never, },);

    const app = makeApp(db, ownerId,);
    const groupRes = await app.handle(
      new Request(
        `http://localhost/api/chats/${groupChatId}/prompt-sections?actorId=${actorB}`,
      ),
    );

    expect(groupRes.status,).toBe(200,);
    const groupBody = (await groupRes.json()) as PromptSectionMetrics;
    expect(requireSection(groupBody, "system",).chars,).toBe(promptB.length,);
    expect(groupBody.sections.some((section,) => section.name === "groupParticipants"),).toBe(true,);

    const storyPrompt = "STORY_LLM_SYSTEM_PROMPT_W11";
    const now = new Date().toISOString();
    await insertModelCapabilities(db, "main-provider", "main-model", now, now, now, {
      context_window: 4096,
    },);

    await insertModelRoleOverrides(db, "main-provider", "main-model", {
      role: ModelRole.Main,
    },);

    await insertModelCapabilities(db, "story-provider", "story-model", now, now, now, {
      context_window: 8192,
    },);

    const worldId = await insertWorlds(db, ownerId, "Story World",);
    const locationId = await insertLocations(db, worldId, "Dragon Cave",);
    const storyChatId = uid();
    await insertChats(db, "Story Chat", ownerId, {
      id: storyChatId,
      type: "direct",
      mode: "story",
      world_id: worldId,
      current_location_id: locationId,
      gm_config: JSON.stringify({
        llmConfig: {
          provider: "story-provider",
          model: "story-model",
          systemPrompt: storyPrompt,
          temperature: 0.7,
          maxTokens: 512,
        },
      },),
    } as never,);

    await insertChatParticipants(db, storyChatId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, storyChatId, actorB, { role_in_chat: "character" as never, },);

    const storyRes = await app.handle(
      new Request(`http://localhost/api/chats/${storyChatId}/prompt-sections`,),
    );

    expect(storyRes.status,).toBe(200,);
    const storyBody = (await storyRes.json()) as PromptSectionMetrics;
    expect(requireSection(storyBody, "system",).chars,).toBe(storyPrompt.length,);
    // Production llmDecision omits providerId/tokenBudget, so the assembler default applies.
    expect(storyBody.budget,).toBe(DEFAULT_CONTEXT_WINDOW.maxContextTokens,);
    expect(requireSection(storyBody, "taskClarification",).chars,).toBe(
      expectedStoryTaskChars(`advance story at "Dragon Cave"`,),
    );

    expect(storyBody.sections.some((section,) => section.name === "taskClarification"),).toBe(true,);
    expect(storyBody.sections.some((section,) => section.name === "groupParticipants"),).toBe(false,);

    const pinnedStoryRes = await app.handle(
      new Request(
        `http://localhost/api/chats/${storyChatId}/prompt-sections?provider=story-provider&modelId=story-model`,
      ),
    );

    expect(pinnedStoryRes.status,).toBe(200,);
    const pinnedStoryBody = (await pinnedStoryRes.json()) as PromptSectionMetrics;
    // Explicit query pins are debug overrides and keep registry budget resolution.
    expect(pinnedStoryBody.budget,).toBe(8192,);

    const actionRes = await app.handle(
      new Request(
        `http://localhost/api/chats/${storyChatId}/prompt-sections?action=inspect%20the%20altar`,
      ),
    );

    expect(actionRes.status,).toBe(200,);
    const actionBody = (await actionRes.json()) as PromptSectionMetrics;
    expect(requireSection(actionBody, "taskClarification",).chars,).toBe(
      expectedStoryTaskChars("inspect the altar",),
    );

    const invalidActionRes = await app.handle(
      new Request(`http://localhost/api/chats/${storyChatId}/prompt-sections?action=`,),
    );

    expect(invalidActionRes.status,).toBe(422,);

    await db.updateTable("chats",)
      .set({
        gm_config: JSON.stringify({
          llmConfig: {
            provider: "story-provider",
            model: "story-model",
            systemPrompt: storyPrompt,
            temperature: 0.7,
            maxTokens: 512,
          },
          actorModels: {
            [actorB]: { provider: "actor-provider", model: "actor-model", },
          },
        },),
      },)
      .where("id", "=", storyChatId,)
      .execute();

    const actorModelRes = await app.handle(
      new Request(`http://localhost/api/chats/${storyChatId}/prompt-sections`,),
    );

    expect(actorModelRes.status,).toBe(200,);
    const actorModelBody = (await actorModelRes.json()) as PromptSectionMetrics;
    // actorModels only feeds modelId; production still omits providerId/tokenBudget.
    expect(actorModelBody.budget,).toBe(DEFAULT_CONTEXT_WINDOW.maxContextTokens,);
    expect(requireSection(actorModelBody, "taskClarification",).chars,).toBe(
      expectedStoryTaskChars(`advance story at "Dragon Cave"`,),
    );

    const plainStoryId = uid();
    await insertChats(db, "Plain Story", ownerId, {
      id: plainStoryId,
      type: "direct",
      mode: "story",
    } as never,);

    await insertChatParticipants(db, plainStoryId, ownerId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, plainStoryId, actorB, { role_in_chat: "character" as never, },);
    const plainRes = await app.handle(
      new Request(`http://localhost/api/chats/${plainStoryId}/prompt-sections`,),
    );

    expect(plainRes.status,).toBe(200,);
    const plainBody = (await plainRes.json()) as PromptSectionMetrics;
    expect(plainBody.budget,).toBe(DEFAULT_CONTEXT_WINDOW.maxContextTokens,);
    expect(requireSection(plainBody, "taskClarification",).chars,).toBe(
      expectedStoryTaskChars(`advance story at "unknown"`,),
    );

    await db.destroy();
  });
});
