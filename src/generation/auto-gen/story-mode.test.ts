// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression test for BUG-story-mode-chat-without-gm-config-silently-skips-generation.
 *
 * triggerStoryModeGeneration bailed out (silent return) when the chat's
 * gm_config column was NULL — the fire-and-forget caller then persisted the
 * user message with no reply and no surfaced error. The fix synthesizes a
 * default LLM GameMasterConfig instead of returning early.
 *
 * mock.module is gated to the isolated canonical gate (`bun run test:unit` /
 * `bun run check`). See src/test-utils/isolate-only.ts.
 *
 * The content-hook chain is injected through GenDeps instead of being
 * mock.module'd: bun's mock.module is process-global and leaks into every
 * suite that loads afterwards.
 */
import { beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { detectHallucinations, } from "../../chat";
import type { DB, } from "../../db/schema";
import {
  initHarnessAdminSettings,
  saveNonprogrammingTosAck,
} from "../../integrations/harness/admin-settings";
import { createLogger, } from "../../logger";
import type { GenerateTextFn, } from "../../story/game-master";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertChats, } from "../../test-utils/insert-helpers";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../../test-utils/isolate-only";
import type { GenDeps, } from "./deps";

// Bun's mock.module is process-global and cannot be unmocked: under
// `bun run` (ISOLATED=true) an earlier file (e.g.
// auto-gen/post-store.test.ts) replaces ../../chat with a stub whose
// detectHallucinations throws SQLITE_BUSY. Probe the real arity and skip
// instead of failing against the stub (pristine-module guard; see
// generation/providers/registry.test.ts).
const chatPristine = detectHallucinations.length > 0;
const describeReal = chatPristine ? describeOrSkipStrict : describe.skip;

createLogger({ level: "error", },);

// Capture the GameMasterConfig passed into GameMasterService so the test can
// assert the synthesized config is `{ type: "llm" }` and that the service was
// actually constructed (i.e. no early return).
let capturedGmConfig: unknown = null;
let executeTurnCalls = 0;
/** Turn result payload the mocked GM returns; tests reassign per case. */
let mockTurnPrompt = "GM hidden prompt.";
let mockTurnResponse: string | null = "The hero advances.";
let capturedEncryptPlaintext: unknown = null;
let capturedHooksContent: unknown = null;
let capturedAcceptResponse: unknown = null;
let capturedGenerateText: GenerateTextFn | null = null;
let hooksAllowed = true;
const generateTextCalls: Array<Record<string, unknown>> = [];
/** When set, the mocked executeTurn passes these provider/model params
 * (mirroring decisions/llm.ts + execute.ts resolution); null = defaults. */
let mockGenerateParams: { provider?: string; model?: string } | null = null;
const resolveProviderCalls: Array<{ provider?: string; model?: string }> = [];

if (STRICTLY_ISOLATED) {
  mock.module("../../story", () => ({
    GameMasterService: class {
      constructor(opts: { gmConfig: unknown; generateText: GenerateTextFn },) {
        capturedGmConfig = opts.gmConfig;
        capturedGenerateText = opts.generateText;
      }

      async initialize() {
        /* noop */
      }

      async executeTurn() {
        executeTurnCalls += 1;
        // Drive the per-actor generateText callback the way the real GM
        // service does: explicit provider/model override + sampling params.
        if (capturedGenerateText) {
          const params: Parameters<GenerateTextFn>[0] = {
            messages: [{ role: "user", content: "turn prompt", },],
            provider: mockGenerateParams ? mockGenerateParams.provider : "actor-provider",
            model: mockGenerateParams ? mockGenerateParams.model : "actor-model",
            temperature: 0.5,
            maxTokens: 100,
          };

          generateTextCalls.push(params,);
          await capturedGenerateText(params,);
        }

        return {
          prompt: mockTurnPrompt,
          response: mockTurnResponse,
          turnId: "turn-1",
          turnNumber: 1,
          actorId: "actor-gm",
        };
      }

      async acceptResponse(_turnId: string, response: unknown,) {
        capturedAcceptResponse = response;
      }
    },
  }),);
}

const { triggerStoryModeGeneration, } = await import("./story-mode");

/**
 * Minimal GenDeps stub whose resolveProvider returns a fake provider that
 * emits a canned completion, plus no-op crypto/encryption deps.
 */
function makeDeps(): GenDeps {
  return {
    resolveProvider: mock(async (args: { provider?: string; model?: string },) => {
      resolveProviderCalls.push(args,);
      return {
        resolvedProviderName: args.provider ?? "test-provider",
        resolvedModel: args.model ?? "test-model",
        resolvedApiKey: "key",
        provider: {
          complete: async () => ({ content: "GM replies.", }),
        },
      };
    },) as unknown as GenDeps["resolveProvider"],
    getSmk: () => null,
    ensureActorKey: mock(async () => {/* noop */},) as unknown as GenDeps["ensureActorKey"],
    getChatEncryptionLevel: mock(async () => "none") as unknown as GenDeps["getChatEncryptionLevel"],
    encryptAtRest: mock(async (args: { plaintext: unknown },) => {
      capturedEncryptPlaintext = args.plaintext;
      return {
        storedContent: "cipher",
        keyId: null,
      };
    },) as unknown as GenDeps["encryptAtRest"],
    // Injected, not mock.module'd: bun's mock.module is process-global
    // and would leak this stub into every suite loaded after.
    runContentHooks: async (args: { content?: unknown },) => {
      capturedHooksContent = args.content;
      return {
        allowed: hooksAllowed,
        dominantEmotion: undefined,
        moodShiftDelta: undefined,
        actorId: "actor-gm",
      };
    },
  } as unknown as GenDeps;
}

/**
 * Seed the minimal rows the story-mode store path FK-checks: user-1 →
 * actor "actor-gm" (the mocked turn's actor) → chat "chat-1".
 * @param db
 */
async function seedStoryChat(db: Kysely<DB>,): Promise<void> {
  // A users row is required for the actor insert (user_id FK).
  await db
    .insertInto("users",)
    .values({
      id: "user-1",
      username: "story-user",
      display_name: "Story User",
      role: "solo",
      status: "active",
      settings: "{}",
    },)
    .execute();

  // The mocked executeTurn returns actorId="actor-gm", which the real
  // message-insert path FK-checks against actors.id — seed the row.
  await db
    .insertInto("actors",)
    .values({
      id: "actor-gm",
      actor_type: "narrator",
      agent_type: "narrator",
      display_name: "GM",
      user_id: "user-1",
      owner_id: "user-1",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();

  // The message insert FK-checks chat_id → chats.id; parent_id → messages.id.
  await insertChats(db, "Story chat", "user-1", { id: "chat-1", } as never,);
}

describeReal("triggerStoryModeGeneration — gm_config NULL must not skip generation", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    capturedGmConfig = null;
    executeTurnCalls = 0;
    mockTurnPrompt = "GM hidden prompt.";
    mockTurnResponse = "The hero advances.";
    capturedEncryptPlaintext = null;
    capturedHooksContent = null;
    capturedAcceptResponse = null;
    hooksAllowed = true;
    generateTextCalls.length = 0;
    mockGenerateParams = null;
    resolveProviderCalls.length = 0;
    const created = await createTestDb();
    db = created.db;
  },);

  test("with null gm_config: constructs GameMasterService with type=llm and executes a turn", async () => {
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    // No early return: the service was constructed AND a turn executed.
    expect(capturedGmConfig,).not.toBeNull();
    expect((capturedGmConfig as { type?: string }).type,).toBe("llm",);
    expect(executeTurnCalls,).toBe(1,);
  }, 10000,);

  test("Human GM (response null): stores no message", async () => {
    mockTurnResponse = null;
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    expect(executeTurnCalls,).toBe(1,);
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(messages,).toHaveLength(0,);
    expect(capturedEncryptPlaintext,).toBeNull();
    expect(capturedAcceptResponse,).toBeNull();
  }, 10000,);

  test("empty-string response: stores no message", async () => {
    mockTurnResponse = "";
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    expect(executeTurnCalls,).toBe(1,);
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(messages,).toHaveLength(0,);
  }, 10000,);

  test("stores the AI response, never the LLM prompt", async () => {
    mockTurnPrompt = "GM hidden prompt — must never be stored.";
    mockTurnResponse = "The hero advances into the dark.";
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    // Every downstream consumer saw the response text, not the prompt.
    expect(capturedEncryptPlaintext,).toBe(mockTurnResponse,);
    expect(capturedHooksContent,).toBe(mockTurnResponse,);
    expect(capturedAcceptResponse,).toBe(mockTurnResponse,);
    // Exactly one message persisted (its content is the encrypted blob
    // from encryptAtRest; the prompt text entered no pipeline stage).
    const messages = await db
      .selectFrom("messages",)
      .select(["id", "content", "actor_id",],)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.content,).toBe("cipher",);
    expect(messages[0]!.actor_id,).toBe("actor-gm",);
  }, 10000,);

  test("valid gmConfig: llmConfig/actorModels/humanGM/escalationThreshold passthrough", async () => {
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: JSON.stringify({
        type: "llm",
        llmConfig: { temperature: 0.7, },
        actorModels: { "actor-gm": { provider: "p", model: "m", }, },
        humanGM: { tone: "grim", },
        escalationThreshold: 3,
      },),
      worldId: null,
      deps: makeDeps(),
    },);

    expect(capturedGmConfig,).toEqual({
      type: "llm",
      llmConfig: { temperature: 0.7, },
      actorModels: { "actor-gm": { provider: "p", model: "m", }, },
      humanGM: { tone: "grim", },
      escalationThreshold: 3,
    },);
  }, 10000,);

  test("invalid gmConfig JSON: synthesizes default LLM config without crashing", async () => {
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: "{{{not-json",
      worldId: null,
      deps: makeDeps(),
    },);

    expect((capturedGmConfig as { type?: string }).type,).toBe("llm",);
    expect(executeTurnCalls,).toBe(1,);
  }, 10000,);

  test("generateText callback: per-actor provider/model override flows to stored message", async () => {
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    expect(generateTextCalls,).toHaveLength(1,);
    expect(generateTextCalls[0],).toMatchObject({
      provider: "actor-provider",
      model: "actor-model",
      temperature: 0.5,
      maxTokens: 100,
    },);

    const messages = await db
      .selectFrom("messages",)
      .select(["model_id", "provider",],)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.model_id,).toBe("actor-model",);
    expect(messages[0]!.provider,).toBe("actor-provider",);
  }, 10000,);

  test("content hooks blocked: no message stored, acceptResponse skipped", async () => {
    hooksAllowed = false;
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    expect(executeTurnCalls,).toBe(1,);
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(messages,).toHaveLength(0,);
    expect(capturedAcceptResponse,).toBeNull();
  }, 10000,);

  test("hallucination detected: unknown proper noun triggers warn path", async () => {
    mockTurnResponse = "Zarathos the Bold conquers the northern realm today.";
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },);

    // Detection is warn-only: the message is still stored and accepted.
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(messages,).toHaveLength(1,);
    expect(capturedAcceptResponse,).toBe(mockTurnResponse,);
  }, 10000,);

  test("story GM llmConfig beats per-chat pin", async () => {
    // As decisions/llm.ts resolves actorModel ?? llmConfig into the
    // generateText params: the GM llmConfig pair must win over the
    // per-chat gm_config provider/model pin.
    mockGenerateParams = { provider: "gm-provider", model: "gm-model", };
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: JSON.stringify({
        type: "llm",
        llmConfig: { provider: "gm-provider", model: "gm-model", systemPrompt: "", temperature: 0.7, maxTokens: 100, },
        provider: "chat-provider",
        model: "chat-model",
      },),
      worldId: null,
      deps: makeDeps(),
    },);

    // The generateText dispatch is the LAST resolve (after the default
    // seed): it must carry the llmConfig pair, not the chat pin.
    const dispatch = resolveProviderCalls[resolveProviderCalls.length - 1];
    expect(dispatch,).toMatchObject({ provider: "gm-provider", model: "gm-model", },);
  }, 10000,);

  test("story actor without actorModels uses chat pin", async () => {
    // Actor reply with no actorModels entry: execute.ts passes no
    // provider/model params, so the chat pin is the fallback.
    mockGenerateParams = {};
    await seedStoryChat(db,);

    await triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: JSON.stringify({
        type: "llm",
        provider: "chat-provider",
        model: "chat-model",
      },),
      worldId: null,
      deps: makeDeps(),
    },);

    const dispatch = resolveProviderCalls[resolveProviderCalls.length - 1];
    expect(dispatch,).toMatchObject({ provider: "chat-provider", model: "chat-model", },);
  }, 10000,);

  test("pinned restricted story actor without ack fails the turn; with ack proceeds", async () => {
    // Registered `codex` profile => coding-plan-restricted, no instance
    // proof: the pinned assert must block dispatch without the admin ack.
    initHarnessAdminSettings({
      enabled: true,
      profiles: [{
        name: "codex",
        command: ["codex", "--acp",],
        harness: "codex",
        transport: "acp",
        tiers: { good: { model: "test/model", capabilities: ["tools",], }, },
        sandboxRoot: process.cwd(),
      } as never,],
    },);

    await saveNonprogrammingTosAck(db, { profile: "codex", use: "roleplay", acknowledged: false, },);
    mockGenerateParams = { provider: "codex", model: "codex-model", };
    await seedStoryChat(db,);

    await expect(triggerStoryModeGeneration({
      database: db,
      config: { templates: { llm: {}, }, encryption: {}, } as never,
      chatId: "chat-1",
      parentMessageId: null,
      userId: "user-1",
      gmConfig: null,
      worldId: null,
      deps: makeDeps(),
    },),).rejects.toThrow(/tos_nonprogramming_unacknowledged:codex/,);

    const blocked = await db.selectFrom("messages",).select("id",).where("chat_id", "=", "chat-1",).execute();
    expect(blocked,).toHaveLength(0,);

    await saveNonprogrammingTosAck(db, { profile: "codex", use: "roleplay", acknowledged: true, },);
    try {
      await triggerStoryModeGeneration({
        database: db,
        config: { templates: { llm: {}, }, encryption: {}, } as never,
        chatId: "chat-1",
        parentMessageId: null,
        userId: "user-1",
        gmConfig: null,
        worldId: null,
        deps: makeDeps(),
      },);
    } finally {
      await saveNonprogrammingTosAck(db, { profile: "codex", use: "roleplay", acknowledged: false, },);
    }

    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", "chat-1",).execute();
    expect(messages,).toHaveLength(1,);
  }, 10000,);
},);
