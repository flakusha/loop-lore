// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Spoiler-free branch read semantics (XG-36): pure filter rules, active-branch
 * scope resolution, cross-surface hiding, default-off parity, and no writes.
 */
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { chatHistorySection, } from "../assistant/prompt/sections/chat-history";
import { gameStateSection, } from "../assistant/prompt/sections/game-state";
import { buildProvisionContext, } from "../assistant/prompt/sections/memories-helpers";
import type { AssembleContext, } from "../assistant/prompt/types";
import { MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import type { DB, } from "../db/schema";
import { getGameStateHistory, getLatestGameState, } from "../game-state";
import { createLogger, } from "../logger";
import { provisionMemories, } from "../memory/provision";
import type { MemoryEntry, } from "../memory/types";
import { getMessageHandler, } from "../routes/messages/read-handlers";
import { createTestDb, resetTestDb, } from "../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertChats,
  insertGameStates,
  insertMessages,
  insertUsers,
} from "../test-utils/insert-helpers";
import { listMessages, } from "./service/read";
import {
  filterGameStatesBySpoilerScope,
  filterMemoriesBySpoilerScope,
  filterMessagesBySpoilerScope,
  isSpoilerScopeActive,
  resolveSpoilerScope,
  spoilerGameStateRejection,
  spoilerMemoryRejection,
  type SpoilerScope,
  UNRESTRICTED_SPOILER_SCOPE,
} from "./spoiler-free";

const activeScope: SpoilerScope = {
  active: true,
  chatId: "spoiler-chat",
  branchId: "branch-a",
  allowedMessageIds: new Set(["m1", "m2", "m3",],),
};

describe("spoiler-free pure helpers", () => {
  test("default off returns every input array unchanged and in order", () => {
    const messages = [{ id: "m1", }, { id: "m-off", },];
    const memories = [{ branchId: "branch-b", sourceMessageIds: ["m5",], }, { sourceMessageId: "m2", },];
    const states = [{ branchId: "branch-b", messageId: "m5", }, { branchId: null, messageId: null, },];

    expect(filterMessagesBySpoilerScope(messages, undefined,),).toBe(messages,);
    expect(filterMessagesBySpoilerScope(messages, UNRESTRICTED_SPOILER_SCOPE,),).toBe(messages,);
    expect(filterMemoriesBySpoilerScope(memories, undefined,),).toBe(memories,);
    expect(filterMemoriesBySpoilerScope(memories, UNRESTRICTED_SPOILER_SCOPE,),).toBe(memories,);
    expect(filterGameStatesBySpoilerScope(states, undefined,),).toBe(states,);
    expect(filterGameStatesBySpoilerScope(states, UNRESTRICTED_SPOILER_SCOPE,),).toBe(states,);
  });

  test("isSpoilerScopeActive requires opt-in, branch and allowed message set", () => {
    expect(isSpoilerScopeActive(activeScope,),).toBe(true,);
    expect(isSpoilerScopeActive(UNRESTRICTED_SPOILER_SCOPE,),).toBe(false,);
    expect(isSpoilerScopeActive(undefined,),).toBe(false,);
    expect(isSpoilerScopeActive({ ...activeScope, branchId: null, },),).toBe(false,);
    expect(isSpoilerScopeActive({ ...activeScope, allowedMessageIds: null, },),).toBe(false,);
  });

  test("active scope filters rows, is idempotent and never mutates inputs", () => {
    const messages = [{ id: "m1", }, { id: "m4", }, { id: "m2", },];
    const memories = [
      { id: "active", branchId: "branch-a", sourceMessageIds: ["m2",], },
      { id: "other", branchId: "branch-b", sourceMessageIds: ["m5",], },
      { id: "future", sourceMessageIds: ["m4",], },
      { id: "agnostic", },
    ];

    const states = [
      { id: "ok", branchId: "branch-a", messageId: "m2", },
      { id: "other", branchId: "branch-b", messageId: "m5", },
      { id: "future", branchId: "branch-a", messageId: "m4", },
      { id: "legacy", branchId: null, messageId: null, },
    ];

    const messagesBefore = structuredClone(messages,);
    const memoriesBefore = structuredClone(memories,);
    const statesBefore = structuredClone(states,);

    const onceMessages = filterMessagesBySpoilerScope(messages, activeScope,);
    const onceMemories = filterMemoriesBySpoilerScope(memories, activeScope,);
    const onceStates = filterGameStatesBySpoilerScope(states, activeScope,);

    expect(onceMessages.map((r,) => r.id),).toEqual(["m1", "m2",],);
    expect(onceMemories.map((r,) => r.id),).toEqual(["active", "agnostic",],);
    expect(onceStates.map((r,) => r.id),).toEqual(["ok",],);
    expect(filterMessagesBySpoilerScope(onceMessages, activeScope,),).toEqual(onceMessages,);
    expect(filterMemoriesBySpoilerScope(onceMemories, activeScope,),).toEqual(onceMemories,);
    expect(filterGameStatesBySpoilerScope(onceStates, activeScope,),).toEqual(onceStates,);
    expect(messages,).toEqual(messagesBefore,);
    expect(memories,).toEqual(memoriesBefore,);
    expect(states,).toEqual(statesBefore,);
  });

  test("rejection reasons are explicit spoiler:* strings", () => {
    expect(spoilerMemoryRejection({ branchId: "branch-b", }, activeScope,),).toBe("spoiler:branch_mismatch",);
    expect(spoilerMemoryRejection({ sourceMessageIds: ["m4",], }, activeScope,),).toBe(
      "spoiler:source_outside_branch",
    );

    expect(spoilerMemoryRejection({ sourceMessageId: "m2", }, activeScope,),).toBeNull();

    expect(
      spoilerMemoryRejection({ sourceMessageIds: ["m4",], sourceChatId: "spoiler-chat", }, activeScope,),
    ).toBe("spoiler:source_outside_branch",);

    expect(
      spoilerMemoryRejection({ sourceMessageIds: ["foreign",], sourceChatId: "other-chat", }, activeScope,),
    ).toBeNull();

    expect(
      spoilerMemoryRejection({
        sourceMessageIds: ["m2", "foreign",],
        sourceChatIds: ["spoiler-chat", "other-chat",],
      }, activeScope,),
    ).toBeNull();

    expect(spoilerMemoryRejection({}, activeScope,),).toBeNull();
    expect(spoilerMemoryRejection({ branchId: "branch-b", }, undefined,),).toBeNull();

    expect(spoilerGameStateRejection({ branchId: "branch-b", messageId: "m2", }, activeScope,),).toBe(
      "spoiler:branch_mismatch",
    );

    expect(spoilerGameStateRejection({ branchId: "branch-a", messageId: "m4", }, activeScope,),).toBe(
      "spoiler:message_outside_branch",
    );

    expect(spoilerGameStateRejection({ branchId: "branch-a", messageId: null, }, activeScope,),).toBeNull();
  });
});

describe("spoiler-free branch scope resolution + cross-surface reads", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  const userId = "spoiler-user";
  const actorId = "spoiler-actor";
  const chatId = "spoiler-chat";
  const branchA = "branch-a";
  const branchB = "branch-b";
  const m1 = "m1";
  const m2 = "m2";
  const m3 = "m3";
  const m4 = "m4";
  const m5 = "m5";

  beforeAll(async () => {
    createLogger({ level: "error", },);
    const testDb = await createTestDb();
    db = testDb.db;
    sqlite = testDb.sqlite;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    resetTestDb(sqlite,);
    await insertUsers(db, "spoiler-owner", "Owner", { id: userId, },);
    await insertActors(db, "Speaker", { id: actorId, },);
    await insertChats(db, "Spoiler chat", userId, { id: chatId, },);

    const base = {
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
    };

    await insertMessages(db, chatId, actorId, MessageRole.User, "msg-one", {
      ...base,
      id: m1,
      created_at: "2026-01-01T00:00:01Z",
    },);

    await insertMessages(db, chatId, actorId, MessageRole.User, "msg-two", {
      ...base,
      id: m2,
      parent_id: m1,
      created_at: "2026-01-01T00:00:02Z",
    },);

    await insertMessages(db, chatId, actorId, MessageRole.Assistant, "msg-three", {
      ...base,
      id: m3,
      parent_id: m2,
      created_at: "2026-01-01T00:00:03Z",
    },);

    // Future / sibling-branch content after the active branch fork point m3.
    await insertMessages(db, chatId, actorId, MessageRole.Assistant, "msg-four", {
      ...base,
      id: m4,
      parent_id: m3,
      created_at: "2026-01-01T00:00:04Z",
    },);

    await insertMessages(db, chatId, actorId, MessageRole.User, "msg-five", {
      ...base,
      id: m5,
      parent_id: m4,
      created_at: "2026-01-01T00:00:05Z",
    },);

    await db
      .insertInto("chat_branches",)
      .values([
        { id: branchA, chat_id: chatId, parent_message_id: m3, name: "Main", is_active: 1, },
        { id: branchB, chat_id: chatId, parent_message_id: m5, name: "Alt", is_active: 0, },
      ],)
      .execute();

    await db
      .updateTable("chats",)
      .set({ active_branch_id: branchA, },)
      .where("id", "=", chatId,)
      .execute();

    const state = (caption: string,) => JSON.stringify({ grid: { width: 4, height: 4, }, entities: [], caption, },);
    await insertGameStates(db, chatId, {
      id: "gs-active",
      state: state("active-state",),
      message_id: m2,
      branch_id: branchA,
      created_at: "2026-01-01T00:00:01Z",
    },);

    await insertGameStates(db, chatId, {
      id: "gs-future",
      state: state("future-state",),
      message_id: m4,
      branch_id: branchA,
      created_at: "2026-01-01T00:00:02Z",
    },);

    await insertGameStates(db, chatId, {
      id: "gs-other",
      state: state("other-state",),
      message_id: m5,
      branch_id: branchB,
      created_at: "2026-01-01T00:00:03Z",
    },);

    const memory = (content: string, opts?: { branchId?: string; sourceMessageIds?: string[] },) =>
      insertActorMemories(db, actorId, content, {
        scope: "character",
        privacy: "public",
        importance: 0.9,
        ...(opts?.branchId ? { branch_id: opts.branchId, } : {}),
        ...(opts?.sourceMessageIds
          ? { source_message_ids: JSON.stringify(opts.sourceMessageIds,), }
          : {}),
      },);

    await memory("mem-active", { branchId: branchA, sourceMessageIds: [m2,], },);
    await memory("mem-other", { branchId: branchB, sourceMessageIds: [m5,], },);
    await memory("mem-future", { branchId: branchA, sourceMessageIds: [m4,], },);
    await memory("mem-agnostic",);
  },);

  test("resolves active branch chain only on explicit spoilerFree opt-in", async () => {
    expect(await resolveSpoilerScope(db, chatId, {},),).toBe(UNRESTRICTED_SPOILER_SCOPE,);
    expect(await resolveSpoilerScope(db, chatId, { spoilerFree: false, },),).toBe(
      UNRESTRICTED_SPOILER_SCOPE,
    );

    const scope = await resolveSpoilerScope(db, chatId, { spoilerFree: true, },);
    expect(scope.active,).toBe(true,);
    expect(scope.branchId,).toBe(branchA,);
    expect([...scope.allowedMessageIds!,],).toEqual([m1, m2, m3,],);

    await db.updateTable("chats",).set({ active_branch_id: null, },).where("id", "=", chatId,).execute();
    expect(await resolveSpoilerScope(db, chatId, { spoilerFree: true, },),).toBe(
      UNRESTRICTED_SPOILER_SCOPE,
    );
  });

  test("messages, prompt history, memory, and game state share the spoiler scope", async () => {
    const scope = await resolveSpoilerScope(db, chatId, { spoilerFree: true, },);

    // Messages list: default active-branch listing is already the chain; the
    // parent-filtered listing hides outside-chain children only when opted in.
    const listOff = await listMessages(db, { chatId, page: 1, pageSize: 20, },);
    const listOn = await listMessages(db, { chatId, page: 1, pageSize: 20, spoilerFree: true, },);
    expect(listOff,).toEqual(listOn,);
    expect(listOff.data.map((r,) => r.id),).toEqual([m1, m2, m3,],);

    const childrenOff = await listMessages(db, { chatId, parentId: m3, },);
    expect(childrenOff.data.map((r,) => r.id),).toEqual([m4,],);
    const childrenOn = await listMessages(db, { chatId, parentId: m3, spoilerFree: true, },);
    expect(childrenOn,).toEqual({ data: [], total: 0, },);

    // Single-message detail: off serves future content, on hides it.
    const deps = { database: db, config: {} as never, regexTransforms: [], };
    const detailCtx = (id: string, query: Record<string, unknown>,) =>
      ({
        params: { id, },
        query,
        body: {},
        request: new Request("http://localhost/x",),
        userId,
        userRole: "user",
      }) as never;

    const detailOff = await getMessageHandler(deps, detailCtx(m4, {},),);
    const detailOn = await getMessageHandler(deps, detailCtx(m4, { spoilerFree: true, },),);
    const detailAllowed = await getMessageHandler(deps, detailCtx(m2, { spoilerFree: true, },),);
    expect(detailOff.status,).toBe(200,);
    expect(detailOn.status,).toBe(404,);
    expect(detailAllowed.status,).toBe(200,);

    // Prompt chat history.
    const historyCtx = (spoilerFree?: boolean,) =>
      ({
        db,
        actor: { id: actorId, },
        chat: { id: chatId, purpose: null, },
        params: { actorId, chatId, modelId: "test-model", ...(spoilerFree ? { spoilerFree, } : {}), },
        isStory: false,
        tokenBudget: 4096,
      }) as unknown as AssembleContext;

    const historyOff = await chatHistorySection.build(historyCtx(),);
    const historyOn = await chatHistorySection.build(historyCtx(true,),);
    expect(historyOff.map((m,) => m.id),).toEqual([m1, m2, m3, m4, m5,],);
    expect(historyOn.map((m,) => m.id),).toEqual([m1, m2, m3,],);

    // Memory provisioning: active + agnostic survive; other branch and
    // out-of-chain source evidence are rejected with spoiler:* reasons.
    const baseCtx = await buildProvisionContext(db, actorId, chatId, null, actorId,);
    expect(baseCtx.branchId,).toBe(branchB,);
    expect(baseCtx.worldVersion,).toBe(3,);
    const spoilerCtx = await buildProvisionContext(db, actorId, chatId, null, actorId, { spoilerScope: scope, },);
    expect(spoilerCtx.branchId,).toBe(branchA,);
    expect(spoilerCtx.worldVersion,).toBe(1,);
    expect(spoilerCtx.spoilerScope,).toBe(scope,);

    const memories: MemoryEntry[] = [
      {
        id: "active",
        actorId,
        content: "mem-active",
        memoryType: "episodic",
        confidence: 0.8,
        importance: 0.9,
        keywords: [],
        pinned: false,
        scope: "character" as const,
        privacy: "public" as const,
        shareability: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        branchId: branchA,
        sourceMessageIds: [m2,],
      },
      {
        id: "other",
        actorId,
        content: "mem-other",
        memoryType: "episodic",
        confidence: 0.8,
        importance: 0.9,
        keywords: [],
        pinned: false,
        scope: "character" as const,
        privacy: "public" as const,
        shareability: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        branchId: branchB,
        sourceMessageIds: [m5,],
      },
      {
        id: "future",
        actorId,
        content: "mem-future",
        memoryType: "episodic",
        confidence: 0.8,
        importance: 0.9,
        keywords: [],
        pinned: false,
        scope: "character" as const,
        privacy: "public" as const,
        shareability: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        branchId: branchA,
        sourceMessageIds: [m4,],
      },
      {
        id: "agnostic",
        actorId,
        content: "mem-agnostic",
        memoryType: "episodic",
        confidence: 0.8,
        importance: 0.9,
        keywords: [],
        pinned: false,
        scope: "character" as const,
        privacy: "public" as const,
        shareability: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];

    const provisionCtx = {
      viewerId: actorId,
      ownerId: actorId,
      chatId,
      worldId: null,
      participantIds: [actorId,],
    };

    const offResult = provisionMemories(memories, provisionCtx,);
    expect(offResult.accepted.map((m,) => m.id),).toEqual(["active", "other", "future", "agnostic",],);
    const onResult = provisionMemories(memories, { ...provisionCtx, spoilerScope: scope, },);
    expect(onResult.accepted.map((m,) => m.id),).toEqual(["active", "agnostic",],);
    expect(onResult.rejected.map((r,) => [r.memory.id, r.reason,]),).toEqual([
      ["other", "spoiler:branch_mismatch",],
      ["future", "spoiler:source_outside_branch",],
    ],);

    // Game-state service reads.
    const latestOff = await getLatestGameState({ database: db, chatId, },);
    const latestOn = await getLatestGameState({ database: db, chatId, spoilerScope: scope, },);
    expect(latestOff?.state.caption,).toBe("other-state",);
    expect(latestOn?.state.caption,).toBe("active-state",);

    const historyStatesOff = await getGameStateHistory({ database: db, chatId, },);
    const historyStatesOn = await getGameStateHistory({ database: db, chatId, spoilerScope: scope, },);
    expect(historyStatesOff.map((r,) => r.id),).toEqual(["gs-other", "gs-future", "gs-active",],);
    expect(historyStatesOn.map((r,) => r.id),).toEqual(["gs-active",],);

    // Prompt game-state section.
    const gsCtx = (spoilerFree?: boolean,) =>
      ({
        db,
        chat: { id: chatId, current_location_id: null, },
        params: { spoilerFree, },
      }) as unknown as AssembleContext;

    const gsOff = await gameStateSection.build(gsCtx(),);
    const gsOn = await gameStateSection.build(gsCtx(true,),);
    expect(gsOff[0]?.content as string,).toContain("other-state",);
    expect(gsOn[0]?.content as string,).toContain("active-state",);
    expect(gsOn[0]?.content as string,).not.toContain("other-state",);
    expect(gsOn[0]?.content as string,).not.toContain("future-state",);
  });

  test("spoiler-free flag without an active scope preserves legacy snapshot branch", async () => {
    const ctx = await buildProvisionContext(db, actorId, chatId, null, actorId, {
      spoilerFree: true,
      spoilerScope: UNRESTRICTED_SPOILER_SCOPE,
    },);

    expect(ctx.branchId,).toBe(branchB,);
    expect(ctx.worldVersion,).toBe(3,);
  });

  test("spoiler-free reads never mutate branch rows", async () => {
    const before = await db.selectFrom("chat_branches",).selectAll().orderBy("id", "asc",).execute();
    const chatBefore = await db
      .selectFrom("chats",)
      .select(["active_branch_id",],)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    const scope = await resolveSpoilerScope(db, chatId, { spoilerFree: true, },);
    filterMessagesBySpoilerScope([{ id: m1, },], scope,);
    filterMemoriesBySpoilerScope([{ branchId: branchB, },], scope,);
    filterGameStatesBySpoilerScope([{ branchId: branchB, messageId: m5, },], scope,);
    await getLatestGameState({ database: db, chatId, spoilerScope: scope, },);
    await getGameStateHistory({ database: db, chatId, spoilerScope: scope, },);
    await listMessages(db, { chatId, spoilerFree: true, },);
    await chatHistorySection.build({
      db,
      actor: { id: actorId, },
      chat: { id: chatId, purpose: null, },
      params: { actorId, chatId, modelId: "test-model", spoilerFree: true, },
      isStory: false,
      tokenBudget: 4096,
    } as unknown as AssembleContext,);

    const after = await db.selectFrom("chat_branches",).selectAll().orderBy("id", "asc",).execute();
    const chatAfter = await db
      .selectFrom("chats",)
      .select(["active_branch_id",],)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    expect(after,).toEqual(before,);
    expect(chatAfter,).toEqual(chatBefore,);
  });
});

describe("isSpoilerScopeActive", () => {
  test("null and undefined scopes are inactive", () => {
    expect(isSpoilerScopeActive(null,),).toBe(false,);
    expect(isSpoilerScopeActive(undefined,),).toBe(false,);
  });

  test("the default-off scope is inactive", () => {
    expect(isSpoilerScopeActive(UNRESTRICTED_SPOILER_SCOPE,),).toBe(false,);
  });

  test("opted-in but unresolved scope parts keep it inactive", () => {
    expect(
      isSpoilerScopeActive({
        active: true,
        chatId: "c1",
        branchId: null,
        allowedMessageIds: new Set(["m1",],),
      },),
    ).toBe(false,);

    expect(
      isSpoilerScopeActive({
        active: true,
        chatId: "c1",
        branchId: "b1",
        allowedMessageIds: null,
      },),
    ).toBe(false,);
  });

  test("opt-out flag wins over resolved scope parts", () => {
    expect(
      isSpoilerScopeActive({
        active: false,
        chatId: "c1",
        branchId: "b1",
        allowedMessageIds: new Set(["m1",],),
      },),
    ).toBe(false,);
  });

  test("an active scope with a resolved chain is active even when it allows nothing", () => {
    expect(
      isSpoilerScopeActive({
        active: true,
        chatId: "c1",
        branchId: "b1",
        allowedMessageIds: new Set<string>(),
      },),
    ).toBe(true,);

    expect(
      isSpoilerScopeActive({ ...activeScope, chatId: null, },),
    ).toBe(true,);
  });

  test("an active scope filters rows to the allowed chain ids; default-off passes rows through", () => {
    const rows = [{ id: "m1", }, { id: "m9", }, { id: null, },];
    expect(filterMessagesBySpoilerScope(rows, activeScope,),).toEqual([
      { id: "m1", },
    ],);

    expect(filterMessagesBySpoilerScope(rows, UNRESTRICTED_SPOILER_SCOPE,),).toBe(
      rows,
    );
  });
});
