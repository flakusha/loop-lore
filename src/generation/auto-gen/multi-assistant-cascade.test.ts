// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Multi-assistant cascade end-to-end
 * (TASK-make-the-multi-assistant-and-multi-llm-chat-rows-actually-pr).
 *
 * Seven cases through triggerAutoGeneration covering the ticketed changes:
 * story turns resolve an actor response (change 1), the story pipeline runs
 * clean with no world_id (change 2 is unit-pinned in
 * index.coverage.test.ts; here world-less chats store messages instead of
 * throwing "No story context available"), story mode cascades across AI
 * participants honouring auto_advance / max_turns (change 3), and direct
 * chats rotate across LLM participants (change 4).
 *
 * Harness: stubbed GenDeps in the makeThrowingDeps injection style of
 * auto-generation.test.ts, plus the mock.module GameMasterService double in
 * the story-mode.test.ts pattern (gated on STRICTLY_ISOLATED with the
 * pristine-module guard). The double records story_turns rows the way
 * recordGmTurn/acceptResponse do (pending → accepted with
 * response_received) and drives the per-actor generateText callback with
 * the chat's actorModels overrides, so the stored-message assertions pin
 * the real story-mode plumbing, not the double.
 *
 * The content-hook chain is injected through GenDeps instead of being
 * mock.module'd: bun's mock.module is process-global and would leak the
 * always-allow stub into every suite that loads afterwards.
 *
 * Parallel-safe: one :memory: DB per test (createTestDb), uid() row ids,
 * no shared buffers; every case seeds its own chat + actors and passes
 * database: explicitly.
 */
import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { detectHallucinations, } from "../../chat";
import type { Config, } from "../../config/schema";
import { TurnStrategy, } from "../../db/enums";
import { TurnStatus, } from "../../db/enums-story/turns";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import type { GenerateTextFn, } from "../../story/game-master";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertChats, } from "../../test-utils/insert-helpers";
import { describeOrSkipStrict, } from "../../test-utils/isolate-only";
import { uid, } from "../../utils";
import { triggerAutoGeneration, } from "./auto-generation";
import { createDefaultDeps, type GenDeps, } from "./deps";

// Bun's mock.module is process-global and cannot be unmocked: under
// `bun run` (ISOLATED=true) an earlier file could replace ../../chat with a
// stub. Probe the real arity and skip instead of failing against the stub
// (pristine-module guard; see generation/providers/registry.test.ts).
const chatPristine = detectHallucinations.length > 0;
const describeReal = chatPristine ? describeOrSkipStrict : describe.skip;

createLogger({ level: "error", },);

// ── GM double state (per-test reset in beforeEach) ───────────────────

/** Queued GM turns; the double shifts one per executeTurn call. */
let turnQueue: Array<{ actorId: string; response: string }> = [];
/** Monotonic turn counter mirroring the real TurnManager numbering. */
let turnCounter = 0;
/** DB the double writes story_turns rows to (set per test). */
let activeDb: Kysely<DB> | null = null;
/** Chat the double attributes story_turns rows to (set per chat). */
let activeChatId: string | null = null;
let capturedGmConfig: unknown = null;
let capturedAcceptResponse: unknown = null;
/** Canned battle-path replies, shifted in call order. */
const battleReplies: string[] = [];
/** Routes one provider.complete call to canned text. Reassigned per test. */
let completeImpl: (messages: Array<{ role?: string; content?: string }>,) => string = () => "canned reply";

mock.module("../../story", () => ({
  GameMasterService: class {
    gmConfig: unknown;
    generateText: GenerateTextFn;

    constructor(opts: { gmConfig: unknown; generateText: GenerateTextFn },) {
      this.gmConfig = opts.gmConfig;
      this.generateText = opts.generateText;
      capturedGmConfig = opts.gmConfig;
    }

    async initialize() {
      /* noop */
    }

    async executeTurn(debugActorId?: string,) {
      const queued = turnQueue.shift();
      // An explicit actor id bypasses turn selection, mirroring
      // getGmDecision: the cascade-selected actor speaks this turn.
      const actorId = debugActorId ?? queued?.actorId ?? "actor-fallback";
      const response = queued?.response ?? "fallback reply";
      // Drive the per-actor generateText callback the way the real GM
      // service does, honouring the chat's actorModels overrides so the
      // stored message assertions pin story-mode's provider resolution.
      const actorModels = (this.gmConfig as {
        actorModels?: Record<string, { provider?: string; model?: string }>;
      } | null)?.actorModels;

      const override = actorModels?.[actorId];
      await this.generateText({
        messages: [{ role: "user", content: `speak as ${actorId}`, },],
        provider: override?.provider,
        model: override?.model,
        temperature: 0.5,
        maxTokens: 100,
      },);

      // Mirror recordGmTurn (pending turn row for acceptResponse below).
      const turnId = uid();
      turnCounter += 1;
      await activeDb!
        .insertInto("story_turns",)
        .values({
          id: turnId,
          chat_id: activeChatId!,
          turn_number: turnCounter,
          actor_id: actorId,
          turn_type: "character_action",
          prompt_sent: `speak as ${actorId}`,
          status: TurnStatus.Pending,
          regeneration_count: 0,
          world_events: "[]",
          quest_progress: "[]",
          gm_decision: "{}",
        },)
        .execute();

      return {
        prompt: `speak as ${actorId}`,
        response,
        turnId,
        turnNumber: turnCounter,
        actorId,
      };
    }

    async acceptResponse(turnId: string, response: string,) {
      // Mirror the real acceptResponse persistence: the turn resolves to
      // accepted carrying the assistant's response text.
      capturedAcceptResponse = response;
      await activeDb!
        .updateTable("story_turns",)
        .set({
          response_received: response,
          status: TurnStatus.Accepted,
          completed_at: new Date().toISOString(),
        },)
        .where("id", "=", turnId,)
        .execute();
    }
  },
}),);

/** Canned provider shared by resolveProvider/buildFailoverList. */
const cannedProvider = {
  capabilities: { streaming: false, },
  complete: async (req: { messages: Array<{ role?: string; content?: string }> },) => ({
    content: completeImpl(req.messages,),
    thinking: undefined,
    finishReason: "stop" as const,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, },
  }),
};

/**
 * Default deps with the LLM boundary canned (no network) plus the
 * no-op crypto/buffer stubs from the makeThrowingDeps pattern.
 */
function makeDeps(): Partial<GenDeps> {
  return {
    ...createDefaultDeps(),
    listProviders:
      (() => [{ name: "mock-provider", capabilities: { streaming: false, }, },]) as unknown as GenDeps["listProviders"],
    cancelGenerationByChat: (() => false) as unknown as GenDeps["cancelGenerationByChat"],
    startGenerationTracking:
      (() => Promise.resolve({ attemptId: uid(), abortSignal: new AbortController().signal, },)) as unknown as GenDeps[
        "startGenerationTracking"
      ],
    completeGeneration: (() => Promise.resolve()) as unknown as GenDeps["completeGeneration"],
    failGeneration: (() => Promise.resolve()) as unknown as GenDeps["failGeneration"],
    getOrCreateBuffer: (() => ({
      append: () => 0,
      signalDone: () => {},
      signalError: () => {},
    })) as unknown as GenDeps["getOrCreateBuffer"],
    scheduleBufferCleanup: (() => {}) as unknown as GenDeps["scheduleBufferCleanup"],
    resolveProvider: ((args: { provider?: string; model?: string },) =>
      Promise.resolve({
        resolvedProviderName: args.provider ?? "test-provider",
        resolvedModel: args.model ?? "test-model",
        resolvedApiKey: "key",
        provider: cannedProvider,
      },)) as unknown as GenDeps["resolveProvider"],
    buildFailoverList:
      ((primaryName: string,) => [{ name: primaryName, provider: cannedProvider, },]) as unknown as GenDeps[
        "buildFailoverList"
      ],
    callWithFailover: ((
      providers: Array<{ provider: { complete: (req: unknown,) => Promise<{ content: string }> } }>,
      req: unknown,
    ) => {
      const first = providers[0]?.provider;
      if (!first) { throw new Error("No providers",); }
      return first.complete(req,);
    }) as unknown as GenDeps["callWithFailover"],
    getSmk: (() => null) as unknown as GenDeps["getSmk"],
    getChatEncryptionLevel: (() => Promise.resolve("none",)) as unknown as GenDeps["getChatEncryptionLevel"],
    encryptAtRest:
      ((args: { plaintext: string },) =>
        Promise.resolve({ storedContent: args.plaintext, keyId: null, },)) as unknown as GenDeps["encryptAtRest"],
    createPromptAssembler: (() => ({
      assemble: async () => ({ messages: [{ role: "system" as const, content: "sys", },], }),
    })) as unknown as GenDeps["createPromptAssembler"],
    markedParse: ((src: string,) => `<p>${src}</p>`) as unknown as GenDeps["markedParse"],
    // Injected, not mock.module'd: bun's mock.module is process-global
    // and would leak this always-allow stub into every suite loaded after.
    runContentHooks: async (args: { actorId?: string },) => ({
      allowed: true,
      dominantEmotion: undefined,
      moodShiftDelta: undefined,
      actorId: args.actorId,
    }),
  };
}

function makeConfig(): Config {
  return {
    generation: {
      defaultProvider: "mock-provider",
      providers: { openaiCompatible: [], },
      defaultModels: {},
    },
    encryption: {
      compressThreshold: 128,
      compressAlgorithm: "gzip",
    },
    templates: { llm: {}, avatar: { merge: "extend", emotions: {}, }, },
  } as unknown as Config;
}

/** Seed a user plus their user-actor row; returns the shared id. */
async function seedUser(db: Kysely<DB>,): Promise<string> {
  const userId = uid();
  await db
    .insertInto("users",)
    .values({
      id: userId,
      username: `user-${userId.slice(0, 8,)}`,
      display_name: "Test User",
      role: "solo",
      status: "active",
      settings: "{}",
    },)
    .execute();

  await db
    .insertInto("actors",)
    .values({
      id: userId,
      actor_type: "user",
      display_name: "Test User",
      user_id: userId,
      owner_id: userId,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();

  return userId;
}

/** Seed one AI character actor. */
async function seedAi(db: Kysely<DB>, name: string,): Promise<string> {
  const id = uid();
  await db
    .insertInto("actors",)
    .values({
      id,
      actor_type: "character",
      display_name: name,
      user_id: null,
      owner_id: null,
      agent_type: "ai",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();

  return id;
}

/** Seed a minimal world row for the with-world case. */
async function seedWorld(db: Kysely<DB>, ownerId: string,): Promise<string> {
  const id = uid();
  await db
    .insertInto("worlds",)
    .values({
      id,
      owner_id: ownerId,
      name: "Test World",
      scan_depth: 0,
      token_budget: 4096,
      difficulty_modifier: 1,
      difficulty_reroll: "none",
      difficulty_state: "normal",
    },)
    .execute();

  return id;
}

async function seedChat(
  db: Kysely<DB>,
  userId: string,
  opts: {
    type: "direct" | "group";
    mode: "story" | "battle";
    maxTurns?: number | null;
    autoAdvance?: number;
    gmConfig?: string | null;
    worldId?: string | null;
  },
): Promise<string> {
  return insertChats(db, `chat-${uid().slice(0, 8,)}`, userId, {
    id: uid(),
    type: opts.type,
    mode: opts.mode,
    world_id: opts.worldId ?? null,
    gm_config: opts.gmConfig ?? null,
    turn_strategy: TurnStrategy.RoundRobin,
    max_turns: opts.maxTurns ?? null,
    auto_advance: opts.autoAdvance ?? 0,
  },);
}

async function addParticipant(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
  role: "owner" | "member",
): Promise<void> {
  await db
    .insertInto("chat_participants",)
    .values({ chat_id: chatId, actor_id: actorId, role_in_chat: role, },)
    .execute();
}

async function storedMessages(db: Kysely<DB>, chatId: string,) {
  return db
    .selectFrom("messages",)
    .select(["actor_id", "content_plaintext", "model_id", "provider",],)
    .where("chat_id", "=", chatId,)
    .execute();
}

async function storyTurns(db: Kysely<DB>, chatId: string,) {
  return db
    .selectFrom("story_turns",)
    .select(["turn_number", "actor_id", "response_received", "status",],)
    .where("chat_id", "=", chatId,)
    .execute();
}

describeReal("multi-assistant cascade (TASK-multi-assistant-cascade)", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let userId: string;

  beforeEach(async () => {
    const created = await createTestDb();
    db = created.db;
    sqlite = created.sqlite;
    activeDb = db;
    activeChatId = null;
    turnQueue = [];
    turnCounter = 0;
    battleReplies.length = 0;
    capturedGmConfig = null;
    capturedAcceptResponse = null;
    completeImpl = (messages,) => {
      const last = messages.length > 0 ? messages[messages.length - 1]!.content ?? "" : "";
      const m = /^speak as (\S+)$/.exec(last,);
      if (m) { return `story reply from ${m[1]}`; }
      return battleReplies.shift() ?? "battle fallback reply";
    };

    userId = await seedUser(db,);
  },);

  afterEach(async () => {
    activeDb = null;
    activeChatId = null;
    await destroyTestDb({ db, sqlite, },);
  },);

  test("variant-2 shape without a world stores one message per LLM", async () => {
    const llmA = await seedAi(db, "LlmA",);
    const llmB = await seedAi(db, "LlmB",);
    const chatId = await seedChat(db, userId, {
      type: "group",
      mode: "story",
      maxTurns: 2,
      autoAdvance: 1,
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, llmA, "member",);
    await addParticipant(db, chatId, llmB, "member",);
    activeChatId = chatId;
    turnQueue = [
      { actorId: llmA, response: "the first voice speaks", },
      { actorId: llmB, response: "the second voice answers", },
    ];

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      deps: makeDeps(),
    },);

    const messages = await storedMessages(db, chatId,);
    expect(messages,).toHaveLength(2,);
    expect(Array.from(messages, (m,) => m.actor_id,).sort(),).toEqual([llmA, llmB,].sort(),);
    expect(Array.from(messages, (m,) => m.content_plaintext,).sort(),).toEqual(
      ["the first voice speaks", "the second voice answers",].sort(),
    );
  }, 10000,);

  test("variant-2 shape with a world stores 2 messages + 2 story_turns with responses", async () => {
    const worldId = await seedWorld(db, userId,);
    const llmA = await seedAi(db, "LlmA",);
    const llmB = await seedAi(db, "LlmB",);
    const chatId = await seedChat(db, userId, {
      type: "group",
      mode: "story",
      maxTurns: 2,
      autoAdvance: 1,
      worldId,
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, llmA, "member",);
    await addParticipant(db, chatId, llmB, "member",);
    activeChatId = chatId;
    turnQueue = [
      { actorId: llmA, response: "the first voice speaks", },
      { actorId: llmB, response: "the second voice answers", },
    ];

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      deps: makeDeps(),
    },);

    const messages = await storedMessages(db, chatId,);
    expect(messages,).toHaveLength(2,);
    expect(Array.from(messages, (m,) => m.actor_id,).sort(),).toEqual([llmA, llmB,].sort(),);

    const turns = await storyTurns(db, chatId,);
    expect(turns,).toHaveLength(2,);
    expect(Array.from(turns, (t,) => t.turn_number,).sort(),).toEqual([1, 2,],);
    for (const turn of turns) {
      expect(turn.response_received,).not.toBeNull();
      expect(turn.status,).toBe(TurnStatus.Accepted,);
    }

    // acceptResponse ran with the assistant text (change 1 end-to-end).
    expect(capturedAcceptResponse,).toBe("the second voice answers",);
  }, 10000,);

  test("variant-10 shape yields 2 messages and honours max_turns: 1 with exactly 1", async () => {
    const charA = await seedAi(db, "CharA",);
    const charB = await seedAi(db, "CharB",);
    const chatId = await seedChat(db, userId, {
      type: "group",
      mode: "story",
      maxTurns: 2,
      autoAdvance: 1,
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, charA, "member",);
    await addParticipant(db, chatId, charB, "member",);
    activeChatId = chatId;
    turnQueue = [
      { actorId: charA, response: "char a speaks", },
      { actorId: charB, response: "char b answers", },
    ];

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      deps: makeDeps(),
    },);

    expect(await storedMessages(db, chatId,),).toHaveLength(2,);

    const cappedId = await seedChat(db, userId, {
      type: "group",
      mode: "story",
      maxTurns: 1,
      autoAdvance: 1,
    },);

    await addParticipant(db, cappedId, userId, "owner",);
    await addParticipant(db, cappedId, charA, "member",);
    await addParticipant(db, cappedId, charB, "member",);
    activeChatId = cappedId;
    turnQueue = [{ actorId: charA, response: "lone capped reply", },];

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId: cappedId,
      parentMessageId: null,
      userId,
      deps: makeDeps(),
    },);

    const capped = await storedMessages(db, cappedId,);
    expect(capped,).toHaveLength(1,);
    expect(capped[0]!.content_plaintext,).toBe("lone capped reply",);
  }, 10000,);

  test("variant-6 shape: two consecutive generations speak from different LLMs", async () => {
    const llmA = await seedAi(db, "LlmA",);
    const llmB = await seedAi(db, "LlmB",);
    const chatId = await seedChat(db, userId, {
      type: "direct",
      mode: "battle",
      maxTurns: 50,
      autoAdvance: 1,
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, llmA, "member",);
    await addParticipant(db, chatId, llmB, "member",);
    battleReplies.push("battle reply one", "battle reply two",);

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      userMessage: "hello",
      deps: makeDeps(),
    },);

    const first = await storedMessages(db, chatId,);
    expect(first,).toHaveLength(1,);
    expect(first[0]!.actor_id,).toBe(llmA,);

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      userMessage: "hello again",
      deps: makeDeps(),
    },);

    const both = await storedMessages(db, chatId,);
    expect(both,).toHaveLength(2,);
    expect(Array.from(both, (m,) => m.actor_id,).sort(),).toEqual([llmA, llmB,].sort(),);
  }, 10000,);

  test("direct 1x1 regression: exactly 1 message, no cascade", async () => {
    const llmA = await seedAi(db, "LlmA",);
    const chatId = await seedChat(db, userId, {
      type: "direct",
      mode: "battle",
      maxTurns: 50,
      autoAdvance: 1,
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, llmA, "member",);
    battleReplies.push("lone battle reply",);

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      userMessage: "hello",
      deps: makeDeps(),
    },);

    const messages = await storedMessages(db, chatId,);
    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.actor_id,).toBe(llmA,);
  }, 10000,);

  test("story direct with 1 LLM regression: exactly 1 message", async () => {
    const llmA = await seedAi(db, "LlmA",);
    const chatId = await seedChat(db, userId, {
      type: "direct",
      mode: "story",
      maxTurns: null,
      autoAdvance: 0,
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, llmA, "member",);
    activeChatId = chatId;
    turnQueue = [{ actorId: llmA, response: "solo story reply", },];

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      deps: makeDeps(),
    },);

    const messages = await storedMessages(db, chatId,);
    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.actor_id,).toBe(llmA,);
    expect(messages[0]!.content_plaintext,).toBe("solo story reply",);
  }, 10000,);

  test("group story chat with gm_config.actorModels pins per-actor models", async () => {
    const llmA = await seedAi(db, "LlmA",);
    const llmB = await seedAi(db, "LlmB",);
    const chatId = await seedChat(db, userId, {
      type: "group",
      mode: "story",
      maxTurns: 2,
      autoAdvance: 1,
      gmConfig: JSON.stringify({
        type: "llm",
        actorModels: {
          [llmA]: { provider: "prov-a", model: "mod-a", },
          [llmB]: { provider: "prov-b", model: "mod-b", },
        },
      },),
    },);

    await addParticipant(db, chatId, userId, "owner",);
    await addParticipant(db, chatId, llmA, "member",);
    await addParticipant(db, chatId, llmB, "member",);
    activeChatId = chatId;
    turnQueue = [
      { actorId: llmA, response: "pinned reply a", },
      { actorId: llmB, response: "pinned reply b", },
    ];

    await triggerAutoGeneration({
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId,
      deps: makeDeps(),
    },);

    const messages = await storedMessages(db, chatId,);
    expect(messages,).toHaveLength(2,);
    const byActor = new Map(messages.map((m,) => [m.actor_id, m,]),);
    expect(byActor.get(llmA,)?.model_id,).toBe("mod-a",);
    expect(byActor.get(llmA,)?.provider,).toBe("prov-a",);
    expect(byActor.get(llmB,)?.model_id,).toBe("mod-b",);
    expect(byActor.get(llmB,)?.provider,).toBe("prov-b",);
    // The GM service received the chat-level gm_config (actorModels source).
    expect(capturedGmConfig,).toEqual(expect.objectContaining({ type: "llm", },),);
  }, 10000,);
},);
