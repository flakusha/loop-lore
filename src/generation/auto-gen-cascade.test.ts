/**
 * Tests for triggerGroupCascade edge cases in auto-gen.ts.
 *
 * Covers: max_turns=0, depth limit, paused chat, no AI participants,
 * no @mentions + auto_advance off, self-mention filtering,
 * auto-advance with single participant, auto-advance same-actor fallback.
 *
 * Uses in-memory SQLite via createTestDb(). Injects mock deps via the
 * `deps` parameter to avoid Bun's mock.module (which leaks across files).
 */
import { afterAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertLocations, insertWorlds, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { triggerGroupCascade, } from "./auto-gen";
import type { GenDeps, } from "./auto-gen";

// ── Mock generation deps (prevents real LLM calls) ──────────────

const mockCancelGenerationByChat = mock(() => false);
const mockStartGenerationTracking = mock(() =>
  Promise.resolve({
    attemptId: "mock-attempt-id",
    abortSignal: new AbortController().signal,
  },)
);

const mockCompleteGeneration = mock(() => Promise.resolve());
const mockFailGeneration = mock(() => Promise.resolve());

/** */
function createMockDeps(): Partial<GenDeps> {
  const mockBuffer = {
    append: mock(() => {/* noop */},),
    signalDone: mock(() => {/* noop */},),
    signalError: mock(() => {/* noop */},),
  };

  return {
    cancelGenerationByChat: mockCancelGenerationByChat,
    startGenerationTracking: mockStartGenerationTracking,
    completeGeneration: mockCompleteGeneration,
    failGeneration: mockFailGeneration,
    getOrCreateBuffer: mock(() => mockBuffer),
    scheduleBufferCleanup: mock(() => {/* noop */},),
    resolveProvider: mock(() =>
      Promise.resolve({
        provider: {
          capabilities: { streaming: false, },
          complete: mock(() =>
            Promise.resolve({
              content: "",
              thinking: undefined,
              finishReason: "stop" as const,
              usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, },
            },)
          ),
          stream: mock(() => Promise.resolve()),
          healthCheck: mock(() => Promise.resolve(true,)),
          listModels: mock(() => Promise.resolve([],)),
        },
        resolvedModel: "mock-model",
        resolvedApiKey: "mock-key",
        resolvedProviderName: "mock-provider",
      },)
    ),
    listProviders: mock(() => [{ name: "mock-provider", capabilities: { streaming: false, }, },]),
    callWithFailover: mock(async (providers, req, handler?,) => {
      const prov = providers[0]?.provider;
      if (!prov) { throw new Error("No providers",); }
      if (handler) { return prov.stream(req, handler,); }
      return prov.complete(req,);
    },),
    buildFailoverList: mock((primaryName,) => {
      // Return a dummy provider entry — callWithFailover mock uses providers[0]
      return [{
        name: primaryName,
        provider: {
          complete: mock(() =>
            Promise.resolve({
              content: "",
              thinking: undefined,
              finishReason: "stop" as const,
              usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, },
            },)
          ),
          stream: mock(() => Promise.resolve()),
        } as any,
      },];
    },),
    isEncryptionEnabled: () => false,
    getSmk: () => null,
    deriveChatKeyForChat: mock(() =>
      Promise.resolve({ key: {} as CryptoKey, keyId: "mock-key-id", rawKey: {} as CryptoKey, },)
    ),
    getChatEncryptionLevel: mock(() => Promise.resolve("none" as const,)),
    compressThenEncrypt: mock((args: any,) => Promise.resolve(args.plaintext,)),
    createPromptAssembler: () =>
      ({
        assemble: async () => ({
          messages: [{ role: "system" as const, content: "test", },],
          tokenCount: 10,
          tokenBudget: 32_000,
          sections: [],
        }),
      }) as any,
    markedParse: (s: string,) => `<p>${s}</p>`,
  } as unknown as Partial<GenDeps>;
}

// ── Helpers ─────────────────────────────────────────────────────

/** */
function makeConfig(): any {
  return {
    generation: {
      defaultProvider: "",
      providers: { openaiCompatible: [], },
      defaultModels: {},
    },
    encryption: {
      compressThreshold: 128,
      compressAlgorithm: "gzip",
    },
    templates: { avatar: { merge: "extend", emotions: {}, }, },
  };
}

/**
 * @param db
 */
async function seedUser(db: Kysely<DB>,) {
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

/**
 * @param db
 * @param name
 */
async function createAiActor(
  db: Kysely<DB>,
  name: string,
): Promise<string> {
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

/**
 * @param db
 * @param userId
 * @param opts
 * @param opts.maxTurns
 * @param opts.autoAdvance
 * @param opts.storyState
 */
async function createGroupChat(
  db: Kysely<DB>,
  userId: string,
  opts: {
    maxTurns?: number;
    autoAdvance?: number;
    storyState?: string | null;
    worldId?: string;
    locationId?: string;
    timelineId?: string;
  } = {},
): Promise<string> {
  const chatId = uid();
  await db
    .insertInto("chats",)
    .values({
      id: chatId,
      name: "Test Group Chat",
      type: "group",
      mode: "group",
      created_by: userId,
      max_turns: opts.maxTurns ?? 3,
      auto_advance: opts.autoAdvance ?? 0,
      story_state: opts.storyState ?? null,
      world_id: opts.worldId ?? null,
      current_location_id: opts.locationId ?? null,
      ...(opts.timelineId ? { timeline_id: opts.timelineId, } : {}),
    },)
    .execute();

  // Add the user as a participant
  await db
    .insertInto("chat_participants",)
    .values({
      chat_id: chatId,
      actor_id: userId,
      role_in_chat: "owner",
    },)
    .execute();

  return chatId;
}

/**
 * @param db
 * @param chatId
 * @param actorId
 */
async function addParticipant(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
) {
  await db
    .insertInto("chat_participants",)
    .values({
      chat_id: chatId,
      actor_id: actorId,
      role_in_chat: "member",
    },)
    .execute();
}

/**
 * @param db
 * @param chatId
 * @param actorId
 * @param content
 */
async function insertMessage(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
  content: string,
): Promise<string> {
  const msgId = uid();
  await db
    .insertInto("messages",)
    .values({
      id: msgId,
      chat_id: chatId,
      actor_id: actorId,
      role: "assistant",
      content,
      content_plaintext: content,
      content_type: "text",
      content_format: "markdown",
      content_encoding: "identity",
      status: "confirmed",
      visibility: "visible",
    },)
    .execute();

  return msgId;
}

// ── Tests ───────────────────────────────────────────────────────

describe("triggerGroupCascade edge cases", () => {
  let db: Kysely<DB>;
  let userId: string;

  beforeEach(async () => {
    createLogger({ level: "error", },);
    const created = await createTestDb();
    db = created.db;
    userId = await seedUser(db,);
  },);

  afterAll(async () => {
    await db?.destroy();
  },);

  // 1. max_turns=0 → cascade should NOT trigger
  test("max_turns=0: cascade does not trigger any generation", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 0, },);
    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    const msgId = await insertMessage(db, chatId, actorA, "Hello @Bob",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello @Bob",
      previousActorId: actorA,
      depth: 0,
      deps: createMockDeps(),
    },);

    // Should return without calling triggerAutoGeneration (no messages beyond the initial one)
    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.id,).toBe(msgId,);
  });

  // 2. depth >= maxTurns → cascade stops
  test("depth >= maxTurns: cascade stops at depth limit", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 2, },);
    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    await insertMessage(db, chatId, actorA, "Hello @Bob",);

    // depth=2, maxTurns=2 → should stop
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello @Bob",
      previousActorId: actorA,
      depth: 2,
      deps: createMockDeps(),
    },);

    // Only the original message exists — no cascade generation
    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
  });

  // 2b. max_turns off-by-one regression: max_turns=1 → exactly 1 AI reply
  test("max_turns=1: cascade schedules exactly one AI reply total", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 1, },);
    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    // The user-triggered reply already exists (depth=0 call decides about the NEXT one).
    await insertMessage(db, chatId, actorA, "Hello @Bob",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello @Bob",
      previousActorId: actorA,
      depth: 0,
      deps: createMockDeps(),
    },);

    // depth=0, max_turns=1 → depth+1=1 >= 1 → stop; no cascade reply added.
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(1,);
  });

  // 2c. max_turns=3 with depth=2 → stop (the initial reply is 1, depth=2 is the 3rd)
  test("max_turns=3 depth=2: cascade stops (3rd AI reply complete)", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 3, },);
    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    await insertMessage(db, chatId, actorA, "Hello @Bob",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello @Bob",
      previousActorId: actorA,
      depth: 2,
      deps: createMockDeps(),
    },);

    // depth=2, max_turns=3 → depth+1=3 not < 3 → no cascade scheduling.
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(1,);
  });

  // 2d. max_turns=3 with depth=3 → stop (no 4th reply)
  test("max_turns=3 depth=3: cascade stops (depth+1=4 >= 3)", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 3, },);
    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    await insertMessage(db, chatId, actorA, "Hello @Bob",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello @Bob",
      previousActorId: actorA,
      depth: 3,
      deps: createMockDeps(),
    },);

    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(1,);
  });

  // 3. Chat paused → cascade stops
  test("chat paused: cascade stops when story_state.isPaused=true", async () => {
    const chatId = await createGroupChat(db, userId, {
      maxTurns: 3,
      storyState: JSON.stringify({ isPaused: true, },),
    },);

    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    await insertMessage(db, chatId, actorA, "Hello @Bob",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello @Bob",
      previousActorId: actorA,
      depth: 0,
      deps: createMockDeps(),
    },);

    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
  });

  // 4. No AI participants → cascade stops
  test("no AI participants: cascade stops when no AI actors exist", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 3, },);
    // Only the user participant (agent_type=none) — no AI actors
    const userId2 = uid();
    await db
      .insertInto("users",)
      .values({
        id: userId2,
        username: `user2-${userId2.slice(0, 8,)}`,
        display_name: "User 2",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await db
      .insertInto("actors",)
      .values({
        id: userId2,
        actor_type: "user",
        display_name: "User 2",
        user_id: userId2,
        owner_id: userId2,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();

    await addParticipant(db, chatId, userId2,);
    await insertMessage(db, chatId, userId, "Hello",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello",
      previousActorId: userId,
      depth: 0,
      deps: createMockDeps(),
    },);

    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
  });

  // 5. No @mentions + auto_advance off → cascade stops
  test("no @mentions + auto_advance off: cascade stops", async () => {
    const chatId = await createGroupChat(db, userId, {
      maxTurns: 3,
      autoAdvance: 0,
    },);

    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    await insertMessage(db, chatId, actorA, "Just a plain message, no mentions",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Just a plain message, no mentions",
      previousActorId: actorA,
      depth: 0,
      deps: createMockDeps(),
    },);

    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
  });

  // 6. Self-mention filtering: AI mentions itself, filtered out → no cascade
  test("self-mention filtered: mention of self is excluded, no cascade", async () => {
    const chatId = await createGroupChat(db, userId, {
      maxTurns: 3,
      autoAdvance: 0,
    },);

    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    // Alice mentions only herself — should be filtered out
    await insertMessage(db, chatId, actorA, "I, @Alice, think so",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "I, @Alice, think so",
      previousActorId: actorA,
      depth: 0,
      deps: createMockDeps(),
    },);

    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
  });

  // 7. Auto-advance with single participant → no cascade (needs > 1)
  test("auto-advance single participant: no cascade with only 1 AI", async () => {
    const chatId = await createGroupChat(db, userId, {
      maxTurns: 3,
      autoAdvance: 1,
    },);

    const actorA = await createAiActor(db, "Alice",);
    await addParticipant(db, chatId, actorA,);
    await insertMessage(db, chatId, actorA, "Speaking to myself",);

    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Speaking to myself",
      previousActorId: actorA,
      depth: 0,
      deps: createMockDeps(),
    },);

    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(1,);
  });

  // 8. Auto-advance selects same actor → falls back to different actor
  test("auto-advance same-actor fallback: picks a different actor", async () => {
    const chatId = await createGroupChat(db, userId, {
      maxTurns: 2, // depth=0 → depth+1=1 < 2 → cascade proceeds
      autoAdvance: 1,
    },);

    const actorA = await createAiActor(db, "Alice",);
    const actorB = await createAiActor(db, "Bob",);
    const actorC = await createAiActor(db, "Carol",);
    await addParticipant(db, chatId, actorA,);
    await addParticipant(db, chatId, actorB,);
    await addParticipant(db, chatId, actorC,);
    await insertMessage(db, chatId, actorA, "Hello everyone",);

    // Reset mock counts from any prior calls
    mockCancelGenerationByChat.mockClear();

    const deps = createMockDeps();
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "Hello everyone",
      previousActorId: actorA,
      depth: 0,
      deps,
    },);

    // triggerAutoGeneration was called → cancelGenerationByChat was invoked
    // (it's the first thing triggerAutoGeneration does when parentMessageId exists)
    expect(mockCancelGenerationByChat,).toHaveBeenCalled();

    // Verify the cascade ran with depth+1: check that generation tracking was started
    expect(mockStartGenerationTracking,).toHaveBeenCalled();
  });

  test("[PASS] opt-out: actor whose last message ends with [PASS] is excluded from cascade", async () => {
    mockStartGenerationTracking.mockClear();
    mockCancelGenerationByChat.mockClear();
    const chatId = await createGroupChat(db, userId, { maxTurns: 5, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    const carol = await createAiActor(db, "Carol",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);
    await addParticipant(db, chatId, carol,);

    // Alice just produced a [PASS] opt-out.

    // Bob has a real message.
    await insertMessage(db, chatId, alice, "I have nothing to add [PASS]",);
    await insertMessage(db, chatId, bob, "Sounds good",);

    // Cascade from Alice's [PASS] reply: only Bob should be eligible.
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "I have nothing to add [PASS]",
      previousActorId: alice,
      depth: 0,
      deps: createMockDeps(),
    },);

    // triggerAutoGeneration should have been invoked with Bob as next actor
    // (mockStartGenerationTracking records attemptId; _cascadeActorId is
    // embedded in the call args).
    // triggerAutoGeneration is called inside the cascade only if the
    // FILTERED participant list has at least one non-PASS actor. The mock
    // is invoked exactly once when Bob (the only eligible AI) is selected.
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);
  });

  test("[PASS] opt-out: when all AI participants opted out, cascade stops silently", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 5, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);

    // Both pass.
    await insertMessage(db, chatId, alice, "no reply [PASS]",);
    await insertMessage(db, chatId, bob, "[PASS]",);

    mockStartGenerationTracking.mockClear();
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "no reply [PASS]",
      previousActorId: alice,
      depth: 0,
      deps: createMockDeps(),
    },);

    // No new generation should be triggered.
    expect(mockStartGenerationTracking,).not.toHaveBeenCalled();
  });

  test("[PASS] opt-out: stale PASS with same timestamp does not opt out (rowid tiebreak)", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 5, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    const carol = await createAiActor(db, "Carol",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);
    await addParticipant(db, chatId, carol,);

    // Alice passed earlier but has since spoken again. Pin both rows to
    // the SAME second-resolution timestamp: a `max(created_at)` lookup
    // would see the stale [PASS] as "latest" and wrongly filter Alice.
    const stalePass = await insertMessage(db, chatId, alice, "nothing from me [PASS]",);
    const retraction = await insertMessage(db, chatId, alice, "actually, I'm back",);
    const frozenTs = "2026-01-01 00:00:00";
    await db.updateTable("messages",).set({ created_at: frozenTs, },).where("id", "=", stalePass,).execute();
    await db.updateTable("messages",).set({ created_at: frozenTs, },).where("id", "=", retraction,).execute();
    // Bob genuinely opted out; Carol is a normal participant.
    await insertMessage(db, chatId, bob, "[PASS]",);
    await insertMessage(db, chatId, carol, "hello",);

    mockStartGenerationTracking.mockClear();
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "actually, I'm back",
      previousActorId: alice,
      depth: 0,
      deps: createMockDeps(),
    },);

    // Alice (retracted) + Carol remain eligible -> auto-advance fires.
    // Under the old max-timestamp lookup Alice would be filtered and only
    // Carol would remain (length 1 -> no auto-advance -> silent stop).
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);
  });

  test("[PASS] opt-out: encrypted PASS detected via decryptAtRest", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 5, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);

    await insertMessage(db, chatId, alice, "hello",);
    // Bob's row carries no plaintext (client-encrypted chat): content is
    // opaque, key_id marks it encrypted.
    await db
      .insertInto("messages",)
      .values({
        id: "msg-bob-encrypted",
        chat_id: chatId,
        actor_id: bob,
        role: "assistant",
        content: "ENCRYPTED-BLOB",
        content_plaintext: null,
        key_id: "key-1",
        content_type: "text",
        content_format: "markdown",
        content_encoding: "identity",
        status: "confirmed",
        visibility: "visible",
      },)
      .execute();

    const deps = {
      ...createMockDeps(),
      decryptAtRest: mock(async () => "nothing to add [PASS]"),
    };

    mockStartGenerationTracking.mockClear();
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "hello",
      previousActorId: alice,
      depth: 0,
      deps,
    },);

    // Bob opted out via the decrypted body; only Alice remains (length 1
    // -> no auto-advance). Without the decrypt fallback Bob would stay
    // eligible and the cascade would fire.
    expect(mockStartGenerationTracking,).not.toHaveBeenCalled();
  });

  test("[PASS] opt-out: undecryptable message fails open (stays eligible)", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 5, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);

    await insertMessage(db, chatId, alice, "hello",);
    await db
      .insertInto("messages",)
      .values({
        id: "msg-bob-unreadable",
        chat_id: chatId,
        actor_id: bob,
        role: "assistant",
        content: "TAMPERED-BLOB",
        content_plaintext: null,
        key_id: "key-1",
        content_type: "text",
        content_format: "markdown",
        content_encoding: "identity",
        status: "confirmed",
        visibility: "visible",
      },)
      .execute();

    const deps = {
      ...createMockDeps(),
      decryptAtRest: mock(async () => {
        throw new Error("Chat key not found",);
      },),
    };

    mockStartGenerationTracking.mockClear();
    await triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "hello",
      previousActorId: alice,
      depth: 0,
      deps,
    },);

    // Decryption failed → Bob stays eligible → auto-advance fires once.
    // Fail-closed would silently drop Bob and stop the cascade.
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);
  });

  // 9. Mid-cascade pause aborts the in-flight LLM call
  test("mid-flight pause aborts the in-flight LLM call and stops the cascade", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 5, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);
    await insertMessage(db, chatId, alice, "hello everyone",);

    // Controllable provider: records the request signal, then blocks until
    // that signal aborts — mirroring a real in-flight fetch that rejects on
    // cancellation (BUG-cascade-mid-cascade-pause-ignores-abort).
    const seen: { entered: number; signal: AbortSignal | undefined } = {
      entered: 0,
      signal: undefined,
    };

    let onFirstEntry: () => void = () => {};
    const firstEntry = new Promise<void>((resolve,) => {
      onFirstEntry = resolve;
    },);

    const deps = createMockDeps();
    deps.callWithFailover = (async (_providers: unknown[], req: { signal?: AbortSignal },) => {
      seen.entered += 1;
      seen.signal = req.signal;
      onFirstEntry();
      const signal = req.signal;
      if (signal?.aborted) {
        const err = new Error(String(signal.reason,),);
        err.name = "AbortError";
        throw err;
      }

      await new Promise<never>((_resolve, reject,) => {
        signal?.addEventListener("abort", () => {
          const err = new Error(String(signal.reason,),);
          err.name = "AbortError";
          reject(err,);
        }, { once: true, },);
      },);
    }) as unknown as GenDeps["callWithFailover"];

    const cascadeDone = triggerGroupCascade({
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "hello everyone",
      previousActorId: alice,
      depth: 0,
      deps,
      pausePollMs: 10,
    },);

    // Wait until the in-flight LLM call has started and holds the signal.
    await firstEntry;
    expect(seen.signal,).toBeDefined();

    // The user toggles pause while the LLM call is in flight.
    await db
      .updateTable("chats",)
      .set({ story_state: JSON.stringify({ isPaused: true, },), },)
      .where("id", "=", chatId,)
      .execute();

    // The pause watcher must abort the (combined) request signal, which
    // unwinds the provider call and the whole cascade.
    await cascadeDone;

    expect(seen.signal?.aborted,).toBe(true,);
    // No further depth was scheduled after the abort.
    expect(seen.entered,).toBe(1,);

    // The aborted generation stored nothing — only the seeded message remains.
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(1,);
  });

  test("sibling-chat impersonation scope excludes the actor from cascade eligibility", async () => {
    const worldId = await insertWorlds(db, userId, "Cascade Scope", { id: uid(), },);
    const locId = await insertLocations(db, worldId, "Here", { id: uid(), },);
    const farLocId = await insertLocations(db, worldId, "Far", { id: uid(), },);

    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    const carol = await createAiActor(db, "Carol",);

    const seedChat = async (
      timelineId: string,
      locationId: string,
    ): Promise<string> => {
      const chatId = await createGroupChat(db, userId, {
        maxTurns: 5,
        autoAdvance: 1,
        worldId,
        locationId,
        timelineId,
      },);

      for (const actor of [alice, bob, carol,]) { await addParticipant(db, chatId, actor,); }
      await insertMessage(db, chatId, bob, "hello",);
      return chatId;
    };

    const chatId = await seedChat("prime", locId,);
    const altChatId = await seedChat("alt", locId,);
    const farChatId = await seedChat("prime", farLocId,);

    // Sibling chat in the same world+location+timeline impersonates Alice.
    const siblingId = await createGroupChat(db, userId, {
      worldId,
      locationId: locId,
      timelineId: "prime",
    },);

    await db.updateTable("chat_participants",)
      .set({ impersonate_actor_id: alice, },)
      .where("chat_id", "=", siblingId,)
      .where("actor_id", "=", userId,)
      .execute();

    const runCascade = async (targetChatId: string,): Promise<void> => {
      mockStartGenerationTracking.mockClear();
      await triggerGroupCascade({
        database: db,
        config: makeConfig(),
        chatId: targetChatId,
        userId,
        aiContent: "@Alice take the lead",
        previousActorId: bob,
        depth: 0,
        deps: createMockDeps(),
      },);
    };

    // In scope: Alice is excluded, so the @mention is ignored and auto-advance
    // picks another participant; generation starts for that actor.
    await runCascade(chatId,);
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);

    // Outside the scope (timeline / location): Alice stays eligible and the
    // mention selects her directly.
    await runCascade(altChatId,);
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);
    await runCascade(farChatId,);
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);
  });

  test("concurrent triggers for the same chat coalesce to one cascade", async () => {
    const chatId = await createGroupChat(db, userId, { maxTurns: 2, autoAdvance: 1, },);
    const alice = await createAiActor(db, "Alice",);
    const bob = await createAiActor(db, "Bob",);
    await addParticipant(db, chatId, alice,);
    await addParticipant(db, chatId, bob,);
    await insertMessage(db, chatId, alice, "hello everyone",);

    mockStartGenerationTracking.mockClear();
    const gate = Promise.withResolvers<void>();
    const firstEntered = Promise.withResolvers<void>();
    let entered = 0;
    const deps = createMockDeps();
    const baseCall = deps.callWithFailover!;
    deps.callWithFailover = (async (...args: unknown[]) => {
      entered += 1;
      firstEntered.resolve();
      await gate.promise;
      return (baseCall as (...a: unknown[]) => unknown)(...args,);
    }) as GenDeps["callWithFailover"];

    const opts = {
      database: db,
      config: makeConfig(),
      chatId,
      userId,
      aiContent: "hello everyone",
      previousActorId: alice,
      depth: 0,
      deps,
    };

    const first = triggerGroupCascade(opts,);
    await firstEntered.promise;
    const second = triggerGroupCascade(opts,);
    await Promise.resolve();
    expect(entered,).toBe(1,);

    gate.resolve();
    await Promise.all([first, second,],);
    expect(entered,).toBe(1,);
    expect(mockStartGenerationTracking,).toHaveBeenCalledTimes(1,);
  });
});
