/**
 * Tests for generate-route.ts — POST /api/generation/generate
 *
 * Covers: input validation, provider resolution, prompt assembly,
 * non-streaming + streaming paths, error handling, DB insert.
 *
 * Uses in-memory SQLite + Kysely test DB. Mocks provider via registry.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { upsertModelCapabilities, } from "../admin/model-capabilities";
import type { Config, } from "../config/schema";
import { configSchema, } from "../config/schema-class";
import { setTestDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import type { Logger, } from "../logger";
import { registry, } from "../plugins/registry";
import type { ToolDefinition, } from "../plugins/types";
import { createTestDb, resetTestDb, } from "../test-utils/create-test-db";
import { MockLLMProvider, } from "../test-utils/mock-provider";
import { activeGenerations, hasInFlightGeneration, } from "./cancellation-manager";
import { gatePluginToolsByRole, handleGenerate, } from "./generate-route";
import { buildGenerationResult, } from "./generate-route/persist";
import { MAX_PROMPT_MESSAGE_CHARS, MAX_PROMPT_MESSAGES, } from "./generate-route/prompt-limits";
import { executeToolCalls, } from "./generate-route/tool-execution";
import { callWithFailover, } from "./providers/call-with-failover";
import { getProvider, registerProvider, unregisterProvider, } from "./providers/registry";
import { bindSharedQuotaEngine, getQuotaEngine, } from "./quota-engine";
import { estimateTokensForPrompt, } from "./routing/task-signal";
import { INSTANCE_POOL, sharedTokenLedger, } from "./routing/token-ledger";

// Bun's mock.module is process-global and cannot be unmocked: without
// --isolate, earlier files (e.g. generate-route/non-stream.test.ts) may have
// replaced call-with-failover / persist / tool-execution with stubs. Probe
// all three (failover throws "All providers failed" on [], persist passes
// content through, tool calls take (toolCalls, ctx?)) and skip instead of
// testing the stubs (pristine-module guard; see
// providers/registry.test.ts).
let failoverPristine = false;
try {
  await callWithFailover([], { model: "m", messages: [], params: {}, },);
} catch (error) {
  failoverPristine = error instanceof Error && error.message.startsWith("All providers failed",);
}

const persistProbe = buildGenerationResult({
  content: "__generate_route_probe__",
  finishReason: "stop",
  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, },
} as never, false,);

const persistPristine = persistProbe.content === "__generate_route_probe__";
const toolExecPristine = executeToolCalls.length > 0;
// The provider registry is also process-global (e.g.
// admin/provider-health-isolated.test.ts replaces it with fakes): a
// sentinel roundtrip detects ANY stub, disconnected or not.
const REGISTRY_PROBE_PROVIDER = "__generate_route_probe__";
const registryPristine = (() => {
  try {
    // Registry stubs (e.g. provider-health.test.ts) export only
    // listProviders/getProvider — a missing register/unregister means stubbed.
    if (typeof registerProvider !== "function" || typeof unregisterProvider !== "function") { return false; }
    registerProvider(REGISTRY_PROBE_PROVIDER, new MockLLMProvider(),);
    const hit = getProvider(REGISTRY_PROBE_PROVIDER,) instanceof MockLLMProvider;
    unregisterProvider(REGISTRY_PROBE_PROVIDER,);
    return hit;
  } catch {
    return false;
  }
})();

const generateFlowPristine = failoverPristine && persistPristine && toolExecPristine && registryPristine;
const describeReal = generateFlowPristine ? describe : describe.skip;

// ── Test DB ──────────────────────────────────────────────────

let testDb: Kysely<DB>;
let testSqlite: Database;

beforeAll(async () => {
  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
},);

// ── Seed helpers ──────────────────────────────────────────────

/**
 * @param testDb
 * @param overrides
 */
async function seedChat(testDb: Kysely<DB>, overrides?: Partial<Record<string, unknown>>,): Promise<string> {
  const id = (overrides?.id as string) ?? randomUUID();
  await testDb
    .insertInto("chats",)
    .values({
      id,
      name: "Test Chat",
      type: "direct",
      mode: "direct",
      created_by: "user-1",
      ...overrides,
    },)
    .execute();

  // Owners set is the authority source — mirror the production create path.
  await testDb
    .insertInto("chat_owners",)
    .values({ chat_id: id, user_id: "user-1", },)
    .execute();

  return id;
}

/**
 * @param testDb
 * @param overrides
 */
async function seedActor(testDb: Kysely<DB>, overrides?: Partial<Record<string, unknown>>,): Promise<string> {
  const id = (overrides?.id as string) ?? randomUUID();
  await testDb
    .insertInto("actors",)
    .values({
      id,
      actor_type: "character",
      display_name: "Bot",
      agent_type: "ai",
      settings: "{}",
      row_version: 0,
      import_spec: "{}",
      ...overrides,
    },)
    .execute();

  return id;
}

/**
 * @param testDb
 * @param chatId
 * @param actorId
 * @param overrides
 */
async function seedMessage(
  testDb: Kysely<DB>,
  chatId: string,
  actorId: string,
  overrides?: Partial<Record<string, unknown>>,
): Promise<string> {
  const id = (overrides?.id as string) ?? randomUUID();

  // A message's author is by definition a participant of its chat, and
  // `validateGenerateRequest` now enforces that for `actorId`. Every call
  // site seeds the actor first, so the actors FK holds.
  await testDb
    .insertInto("chat_participants",)
    .values({ chat_id: chatId, actor_id: actorId, },)
    .execute();

  await testDb
    .insertInto("messages",)
    .values({
      id,
      chat_id: chatId,
      actor_id: actorId,
      role: "user",
      content: "Hello",
      content_type: "text",
      content_format: "markdown",
      content_encoding: "identity",
      status: "confirmed",
      visibility: "visible",
      ...overrides,
    },)
    .execute();

  return id;
}

// ── Test helpers ──────────────────────────────────────────────

/**
 * @param overrides
 */
function makeRequest(overrides?: Partial<Record<string, unknown>>,): Record<string, unknown> {
  return {
    chatId: "chat-1",
    parentMessageId: "msg-1",
    actorId: "actor-1",
    idempotencyKey: "idemp-1",
    ...overrides,
  };
}

/**
 * Fully deterministic config: schema defaults (not ambient loadConfig(),
 * which can be another file's partial mock in a full-suite run) plus the
 * mock-provider generation wiring these tests assert against.
 */
function makeConfig(): Config {
  return {
    ...configSchema.defaults,
    generation: {
      providers: {
        openaiCompatible: [],
        anthropic: undefined,
        ollamaNative: undefined,
        sd: undefined,
      },
      defaultProvider: "mock-provider",
      defaultModels: { "mock-provider": "mock-model", },
    },
  };
}

// ── Setup ─────────────────────────────────────────────────────

let mockProvider: MockLLMProvider;

beforeEach(async () => {
  // Init logger for cancellation-tracker
  createLogger({ level: "error", },);

  // Register mock provider — reuse existing entry if present (module-level registry)
  const existing = getProvider("mock-provider",);
  mockProvider = new MockLLMProvider();
  if (existing) {
    Object.assign(existing, mockProvider,);
  } else {
    registerProvider("mock-provider", mockProvider,);
  }

  // Clear all test tables
  resetTestDb(testSqlite,);

  // Seed user for FK constraints (seedChat references created_by: "user-1")
  await testDb.insertInto("users",).values({
    id: "user-1",
    username: "test",
    display_name: "Test",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();

  setTestDatabase(testDb,);
},);

afterAll(() => {
  // The registry is process-global: a leftover mock provider would flip
  // isLlmGenerationConfigured() to true for every later test file (e.g.
  // routes/messages/reply.test.ts takes the LLM path and returns replied:false).
  unregisterProvider("mock-provider",);
  registry.unregisterAll();
  setTestDatabase(null,);
  testSqlite.close();
},);

// ── Tests ──────────────────────────────────────────────────────

describe("handleGenerate — input validation", () => {
  test("returns 400 when chatId missing", async () => {
    const body = makeRequest({ chatId: undefined, },);
    const res = await handleGenerate({ body, database: testDb, },);
    expect(res.status,).toBe(400,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.error,).toContain("chatId",);
  });

  test("returns 400 when parentMessageId missing", async () => {
    const body = makeRequest({ parentMessageId: undefined, },);
    const res = await handleGenerate({ body, database: testDb, },);
    expect(res.status,).toBe(400,);
  });

  test("returns 400 when actorId missing", async () => {
    const body = makeRequest({ actorId: undefined, },);
    const res = await handleGenerate({ body, database: testDb, },);
    expect(res.status,).toBe(400,);
  });

  test("returns 400 when idempotencyKey missing", async () => {
    const body = makeRequest({ idempotencyKey: undefined, },);
    const res = await handleGenerate({ body, database: testDb, },);
    expect(res.status,).toBe(400,);
  });

  test("returns 400 when the prompt array exceeds the message cap", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prompt-messages", },);
    await seedActor(testDb, { id: "actor-1", },);
    await testDb
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: "actor-1", },)
      .execute();

    const body = makeRequest({
      chatId,
      prompt: Array.from({ length: MAX_PROMPT_MESSAGES + 1, }, () => ({ role: "user", content: "Hi", }),),
    },);

    const res = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
    expect(res.status,).toBe(400,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.error,).toContain("prompt must have at most",);
  });

  test("returns 400 when one prompt message is oversized", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prompt-content", },);
    await seedActor(testDb, { id: "actor-1", },);
    await testDb
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: "actor-1", },)
      .execute();

    const body = makeRequest({
      chatId,
      prompt: [{ role: "user", content: "x".repeat(MAX_PROMPT_MESSAGE_CHARS + 1,), },],
    },);

    const res = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
    expect(res.status,).toBe(400,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.error,).toContain("content must be at most",);
  });
});

/** The logger {@link captureWarnings} displaced; null when none was installed. */
let priorLogger: Logger | null = null;

/**
 * Swap the global logger for a warn recorder and return the array it fills.
 *
 * `getLogger()` throws when no logger is installed and this file must run
 * standalone, so the prior logger is snapshotted defensively — the same shape
 * `solo-mode-warning.test.ts` uses. {@link restoreLogger} puts it back.
 */
function captureWarnings(): CapturedWarn[] {
  const warns: CapturedWarn[] = [];
  const recorder: Logger = {
    trace: () => {},
    fatal: () => {},
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (message: string | Record<string, unknown>, meta?: Record<string, unknown>,) => {
      warns.push({ message: typeof message === "string" ? message : "", meta, },);
    },
    child: () => recorder,
    addTransport: () => {},
    setBindings: () => {},
    setLevel: () => {},
    flush: async () => {},
  };

  priorLogger = null;
  try {
    priorLogger = getLogger();
  } catch {
    // None installed — restoreLogger then leaves the recorder in place.
  }

  setGlobalLogger(recorder,);
  return warns;
}

/**
 * Reinstate a real logger, displacing the {@link captureWarnings} recorder.
 *
 * When nothing was installed the recorder would otherwise stay global and
 * silently swallow logging for every later file in the run, so fall back to
 * the same quiet logger the file-level `beforeEach` installs.
 */
function restoreLogger(): void {
  if (priorLogger) { setGlobalLogger(priorLogger,); }
}

/** One captured warn call. */
interface CapturedWarn {
  message: string;
  meta?: Record<string, unknown>;
}

describe("gatePluginToolsByRole", () => {
  const toolA: ToolDefinition = {
    name: "play_card_battle",
    description: "Card battle",
    parameters: {},
    handler: async () => ({ content: "ok", }),
  };

  const toolB: ToolDefinition = {
    name: "play_rps",
    description: "RPS",
    parameters: {},
    handler: async () => ({ content: "ok", }),
  };

  beforeEach(() => {
    registry.unregisterAll();
    registry.register({
      manifest: { name: "card-battle", version: "1.0.0", description: "", author: "t", },
      origin: "core",
      directory: "/tmp/card-battle",
    },);

    registry.register({
      manifest: { name: "rps", version: "1.0.0", description: "", author: "t", },
      origin: "core",
      directory: "/tmp/rps",
    },);

    registry.addTools("card-battle", [toolA,],);
    registry.addTools("rps", [toolB,],);
  },);

  afterEach(() => {
    restoreLogger();
  },);

  test("returns every registered tool when no role assigned", () => {
    // UNASSIGNED is not an authorization failure. `agent_role` is a per-character
    // plugin persona, not an authz principal, and the caller has already run
    // `checkChatAccess`. Denying here would disable every plugin tool in any
    // deployment where no character is given a role — see the JSDoc on the gate.
    const tools = gatePluginToolsByRole(null,);
    expect(tools.map((t,) => t.name),).toEqual(["play_card_battle", "play_rps",],);
  });

  test("returns zero tools when the assigned role is not registered (fail closed)", () => {
    // SECURITY (BUG-plugin-tool-authorization-fails-open): an id that no plugin
    // registers — a typo, a stale assignment, a role from a disabled plugin —
    // used to return the FULL tool list, so an unresolvable role widened the
    // surface instead of narrowing it. It must deny, exactly like an empty
    // allowlist, and log so the misconfiguration is diagnosable.
    const warns = captureWarnings();
    const tools = gatePluginToolsByRole("missing-role",);

    expect(tools,).toEqual([],);
    expect(warns.some((w,) => w.message.includes("unresolvable agent role",)),).toBe(true,);
    expect(warns.find((w,) => w.message.includes("unresolvable agent role",))?.meta?.agentRole,)
      .toBe("missing-role",);
  });

  test("still denies (and does not log) for an empty role when the id resolves", () => {
    registry.addAgentRoles("card-battle", [
      { id: "empty-role", name: "Empty", description: "", systemPrompt: "", tools: [], },
    ],);

    const warns = captureWarnings();
    const tools = gatePluginToolsByRole("empty-role",);

    expect(tools,).toEqual([],);
    // An empty allowlist is a configured deny, not a misconfiguration — the
    // audit line is reserved for ids that cannot be resolved at all.
    expect(warns.some((w,) => w.message.includes("unresolvable agent role",)),).toBe(false,);
  });

  test("gates tools to the role's declared list", () => {
    registry.addAgentRoles("card-battle", [
      { id: "card-battler", name: "Card Battler", description: "", systemPrompt: "", tools: ["play_card_battle",], },
    ],);

    const tools = gatePluginToolsByRole("card-battler",);
    expect(tools.map((t,) => t.name),).toEqual(["play_card_battle",],);
  });

  test("returns zero tools when role declares empty tool list (explicit deny)", () => {
    // SECURITY (BUG-plugin-tool-gating-empty-role-bypass): an empty allowlist
    // is an explicit "deny all", not a fallback to "allow all". Role assignment
    // implies intent — if the admin configured `tools: []`, the actor gets no
    // plugin tools. This is intentional and stricter than `agentRole === null`
    // (unassigned) which still exposes all tools.
    registry.addAgentRoles("card-battle", [
      { id: "card-battler", name: "Card Battler", description: "", systemPrompt: "", tools: [], },
    ],);

    const tools = gatePluginToolsByRole("card-battler",);
    expect(tools,).toEqual([],);
  });
});

describe("handleGenerate — provisioned resource", () => {
  test("quota-exhausted resource returns 429 without a provider call", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-quota", },);
    await seedActor(testDb, { id: "actor-1", },);
    const parentMessageId = await seedMessage(testDb, chatId, "actor-1",);

    await testDb
      .insertInto("resource_records",)
      .values({
        id: "res-prov-exhausted",
        owner_id: "user-1",
        type: "inference",
        provider: "mock-provider",
        endpoint: "http://localhost:8080/v1",
        credential_ref: "sha256:abc",
        quota: JSON.stringify({ requestsPerMinute: 1, },),
        status: "active",
      },)
      .execute();

    // Exhaust the single-request window through the shared engine the
    // handler passes to the facade (bound to the fixture DB, as startup
    // binds it to the app DB in production).
    bindSharedQuotaEngine(testDb,);
    const quota = getQuotaEngine();
    await quota.consumeRequest("res-prov-exhausted", { requestsPerMinute: 1, },);
    // Unbind: the in-memory count survives (that is the bug being guarded
    // against), the DB row proves the window is genuinely spent.
    bindSharedQuotaEngine(null,);

    // Patch the facade's provider call: the guard must reject first.
    const provider = getProvider("mock-provider",) as MockLLMProvider;
    let calls = 0;
    const originalComplete = provider.complete;
    provider.complete = async (req,) => {
      calls += 1;
      return originalComplete.call(provider, req,);
    };

    try {
      const config = makeConfig();
      const body = makeRequest({ chatId, parentMessageId, resourceId: "res-prov-exhausted", },);
      const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
      expect(res.status,).toBe(429,);
      expect(calls,).toBe(0,);
    } finally {
      provider.complete = originalComplete;
      quota.invalidate("res-prov-exhausted",);
    }
  });

  test("fresh provisioned resource routes to the provider", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-fresh", },);
    await seedActor(testDb, { id: "actor-1", },);
    const parentMessageId = await seedMessage(testDb, chatId, "actor-1",);

    await testDb
      .insertInto("resource_records",)
      .values({
        id: "res-prov-fresh",
        owner_id: "user-1",
        type: "inference",
        provider: "mock-provider",
        endpoint: "http://localhost:8080/v1",
        credential_ref: "sha256:abc",
        quota: JSON.stringify({ requestsPerMinute: 5, },),
        status: "active",
      },)
      .execute();

    const config = makeConfig();
    const body = makeRequest({
      chatId,
      parentMessageId,
      resourceId: "res-prov-fresh",
      prompt: [{ role: "user" as const, content: "Hi", },],
    },);

    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
    expect(res.status,).toBe(200,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok,).toBe(true,);
    expect(data.content,).toBe("Mock response content",);
  });

  test("unknown provisioned resource returns 422, not 500", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-unknown", },);
    await seedActor(testDb, { id: "actor-1", },);
    const parentMessageId = await seedMessage(testDb, chatId, "actor-1",);

    const config = makeConfig();
    const body = makeRequest({ chatId, parentMessageId, resourceId: "res-prov-nope", },);
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
    expect(res.status,).toBe(422,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.error,).toContain("Provider resolution failed",);
  });

  test("malformed resourceId is rejected with 400", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-malformed", },);
    await seedActor(testDb, { id: "actor-1", },);
    await testDb
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: "actor-1", },)
      .execute();

    const config = makeConfig();
    const body = makeRequest({ chatId, resourceId: 123 as unknown as string, },);
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
    expect(res.status,).toBe(400,);
  });

  test("clamps the requested maxTokens to the model capability ceiling", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-clamp", },);
    await seedActor(testDb, { id: "actor-1", },);
    const parentMessageId = await seedMessage(testDb, chatId, "actor-1",);

    await testDb
      .insertInto("resource_records",)
      .values({
        id: "res-prov-clamp",
        owner_id: "user-1",
        type: "inference",
        provider: "mock-provider",
        endpoint: "http://localhost:8080/v1",
        credential_ref: "sha256:abc",
        quota: JSON.stringify({ requestsPerMinute: 5, },),
        status: "active",
      },)
      .execute();

    await upsertModelCapabilities(testDb, "mock-provider", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    const provider = getProvider("mock-provider",) as MockLLMProvider;
    let dispatchedMaxTokens: number | undefined;
    const originalComplete = provider.complete;
    provider.complete = async (req,) => {
      dispatchedMaxTokens = req.params.maxTokens;
      return originalComplete.call(provider, req,);
    };

    try {
      const body = makeRequest({
        chatId,
        parentMessageId,
        resourceId: "res-prov-clamp",
        prompt: [{ role: "user" as const, content: "Hi", },],
        maxTokens: 999_999_999,
      },);

      const res = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
      expect(res.status,).toBe(200,);
      expect(dispatchedMaxTokens,).toBe(1024,);
    } finally {
      provider.complete = originalComplete;
    }
  });

  test("rejects resourceId combined with an explicit provider with 400", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-provider-pin", },);
    await seedActor(testDb, { id: "actor-1", },);
    await testDb
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: "actor-1", },)
      .execute();

    const provider = getProvider("mock-provider",) as MockLLMProvider;
    let calls = 0;
    const originalComplete = provider.complete;
    provider.complete = async (req,) => {
      calls += 1;
      return originalComplete.call(provider, req,);
    };

    try {
      const body = makeRequest({
        chatId,
        resourceId: "res-prov-pinned",
        provider: "mock-provider",
      },);

      const res = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
      expect(res.status,).toBe(400,);
      const data = (await res.json()) as Record<string, unknown>;
      expect(data.error,).toContain("provider",);
      expect(calls,).toBe(0,);
    } finally {
      provider.complete = originalComplete;
    }
  });

  test("two concurrent same-key resource requests dispatch once and reject the duplicate", async () => {
    const chatId = await seedChat(testDb, { id: "chat-prov-concurrent", },);
    await seedActor(testDb, { id: "actor-1", },);
    const parentMessageId = await seedMessage(testDb, chatId, "actor-1",);

    await testDb
      .insertInto("resource_records",)
      .values({
        id: "res-prov-concurrent",
        owner_id: "user-1",
        type: "inference",
        provider: "mock-provider",
        endpoint: "http://localhost:8080/v1",
        credential_ref: "sha256:abc",
        quota: JSON.stringify({ requestsPerMinute: 5, },),
        status: "active",
      },)
      .execute();

    const provider = getProvider("mock-provider",) as MockLLMProvider;
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    const originalComplete = provider.complete;
    provider.complete = async (req,) => {
      calls += 1;
      await gate;
      return originalComplete.call(provider, req,);
    };

    const key = "idemp-resource-concurrent";
    try {
      const body = makeRequest({
        chatId,
        parentMessageId,
        resourceId: "res-prov-concurrent",
        idempotencyKey: key,
        prompt: [{ role: "user" as const, content: "Hi", },],
      },);

      const opts = { body, database: testDb, config: makeConfig(), userId: "user-1", };
      const a = handleGenerate(opts,);
      const b = handleGenerate(opts,);
      // The gated dispatch stays in flight; the duplicate 409 settles first.
      await Promise.race([Promise.any([a, b,],), Bun.sleep(1000,),],);
      release();
      const results = await Promise.all([a, b,],);
      expect(results.map((res,) => res.status).sort(),).toEqual([200, 409,],);
      expect(calls,).toBe(1,);
      expect(await hasInFlightGeneration(testDb, key,),).toBe(false,);
      expect([...activeGenerations.values(),].some((active,) => active.idempotencyKey === key),).toBe(false,);
    } finally {
      release();
      provider.complete = originalComplete;
    }
  });
});

describe("handleGenerate — provider resolution", () => {
  test("returns 422 when provider not found in registry", async () => {
    const config = makeConfig();
    config.generation.defaultProvider = "nonexistent";
    // Seed chat so the access check passes; provider resolution fails after.
    // The default `actorId` needs a participant row too — validate.ts checks
    // that before it ever reaches provider resolution.
    await seedChat(testDb, { id: "chat-1", },);

    await seedActor(testDb, { id: "actor-1", },);
    await testDb
      .insertInto("chat_participants",)
      .values({ chat_id: "chat-1", actor_id: "actor-1", },)
      .execute();

    const body = makeRequest({ provider: "nonexistent", },);
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
    expect(res.status,).toBe(422,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.error,).toContain("Provider resolution failed",);
  });
});

describeReal("handleGenerate — non-streaming (complete)", () => {
  test("returns 200 with generated content using explicit prompt", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Test prompt", },],
      stream: false,
    },);

    const config = makeConfig();
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
    const data = (await res.json()) as Record<string, unknown>;

    expect(res.status,).toBe(200,);
    expect(data.ok,).toBe(true,);
    expect(data.content,).toBe("Mock response content",);
    expect(data.attemptId,).toBeDefined();
    expect(data.messageId,).toBeDefined();
    expect((data.tokenUsage as Record<string, number>).totalTokens,).toBe(30,);
  });

  test("applies the selected chat format before provider dispatch", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);
    let dispatchedContent: string | undefined;
    const provider = getProvider("mock-provider",) as MockLLMProvider;
    const originalComplete = provider.complete;
    provider.complete = async (req,) => {
      dispatchedContent = req.messages[0]?.content;
      return originalComplete.call(provider, req,);
    };

    const config = makeConfig();
    config.templates.llm.chatFormats.chatml = {
      system: "<|im_start|>system\n${content}<|im_end|>",
      user: "<|im_start|>user\n${content}<|im_end|>",
      assistant: "<|im_start|>assistant\n${content}<|im_end|>",
    };

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Test prompt", },],
      format: "chatml",
      stream: false,
    },);

    try {
      const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
      expect(res.status,).toBe(200,);
      expect(dispatchedContent,).toBe("<|im_start|>user\nTest prompt<|im_end|>",);
    } finally {
      provider.complete = originalComplete;
    }
  });

  test("stores message in DB on success", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Hi", },],
      stream: false,
    },);

    const config = makeConfig();
    await handleGenerate({ body, database: testDb, config, userId: "user-1", },);

    const messages = await testDb.selectFrom("messages",).selectAll().execute();
    expect(messages.length,).toBeGreaterThanOrEqual(1,);
    const genMsg = messages.find((m,) => m.id !== msgId);
    expect(genMsg,).toBeDefined();
    const msg = genMsg as NonNullable<typeof genMsg>;
    expect(msg.role,).toBe("assistant",);
    expect(msg.content,).toBe("Mock response content",);
    expect(msg.chat_id,).toBe(chatId,);
    expect(msg.provider,).toBe("mock-provider",);
    expect(msg.model_id,).toBe("mock-model",);
  });

  test("returns 500 when provider throws", async () => {
    const prov = getProvider("mock-provider",) as MockLLMProvider;
    prov.failOnCall = true;

    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Hi", },],
      stream: false,
    },);

    const config = makeConfig();
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);
    expect(res.status,).toBe(500,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.error,).toContain("Generation failed",);
  });
},);

describeReal("handleGenerate — output budget", () => {
  test("clamps the requested maxTokens to the model capability ceiling", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    await upsertModelCapabilities(testDb, "mock-provider", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    const provider = getProvider("mock-provider",) as MockLLMProvider;
    let dispatchedMaxTokens: number | undefined;
    const originalComplete = provider.complete;
    provider.complete = async (req,) => {
      dispatchedMaxTokens = req.params.maxTokens;
      return originalComplete.call(provider, req,);
    };

    try {
      const body = makeRequest({
        chatId,
        actorId,
        parentMessageId: msgId,
        prompt: [{ role: "user" as const, content: "Hi", },],
        maxTokens: 999_999_999,
        stream: false,
      },);

      const res = await handleGenerate({ body, database: testDb, config: makeConfig(), userId: "user-1", },);
      expect(res.status,).toBe(200,);
      expect(dispatchedMaxTokens,).toBe(1024,);
    } finally {
      provider.complete = originalComplete;
    }
  });
},);

describeReal("handleGenerate — streaming (SSE)", () => {
  test("returns SSE stream with content and done events", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Stream test", },],
      stream: true,
    },);

    const config = makeConfig();
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);

    expect(res.status,).toBe(200,);
    expect(res.headers.get("Content-Type",),).toBe("text/event-stream",);

    const text = await res.text();
    expect(text,).toContain("Mock ",);
    expect(text,).toContain("streamed ",);
    expect(text,).toContain("response",);
    expect(text,).toContain('"type":"done"',);
  });

  test("stores streamed response in DB", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Stream test", },],
      stream: true,
    },);

    const config = makeConfig();
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);

    // Consume the SSE stream to trigger the start() callback which stores the message
    const reader = res.body?.getReader();
    if (reader) {
      while (true) {
        const { done, } = await reader.read();
        if (done) { break; }
      }
    }

    const messages = await testDb
      .selectFrom("messages",)
      .selectAll()
      .where("role", "=", "assistant",)
      .execute();

    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.content,).toBe("Mock streamed response",);
  });

  test("returns SSE error event when provider throws during stream", async () => {
    const prov = getProvider("mock-provider",) as MockLLMProvider;
    prov.streamError = true;

    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb,);
    const msgId = await seedMessage(testDb, chatId, actorId,);

    const body = makeRequest({
      chatId,
      actorId,
      parentMessageId: msgId,
      prompt: [{ role: "user" as const, content: "Stream error", },],
      stream: true,
    },);

    const config = makeConfig();
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);

    const text = await res.text();
    // Should contain error event
    expect(text,).toContain("error",);
  });
},);

describeReal("handleGenerate — prompt assembly path", () => {
  test("uses PromptAssembler when no explicit prompt given", async () => {
    const chatId = await seedChat(testDb,);
    const actorId = await seedActor(testDb, {
      id: "actor-prompt-test",
      system_prompt: "You are a test bot.",
    },);

    const msgId = await seedMessage(testDb, chatId, actorId, {
      status: "confirmed",
    },);

    const body = makeRequest({
      chatId,
      actorId: "actor-prompt-test",
      parentMessageId: msgId,
      stream: false,
      // No prompt property — triggers PromptAssembler
    },);

    const config = makeConfig();
    const res = await handleGenerate({ body, database: testDb, config, userId: "user-1", },);

    expect(res.status,).toBe(200,);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok,).toBe(true,);
    // PromptAssembler should have included the system prompt
    expect(data.content,).toBeDefined();
  });
},);

describeReal("handleGenerate — D5 prognosis over assembled prompt (CJK estimate)", () => {
  test("a CJK-heavy assembled prompt exceeds the headroom under the script-aware estimate where ceil(chars/4) would have admitted the capped primary", async () => {
    const primary = new MockLLMProvider();
    const fallback = new MockLLMProvider();
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const primaryComplete = primary.complete.bind(primary,);
    primary.complete = async (req,) => {
      if (req.auxTask === undefined) { primaryCalls++; }
      return primaryComplete(req,);
    };

    const fallbackComplete = fallback.complete.bind(fallback,);
    fallback.complete = async (req,) => {
      if (req.auxTask === undefined) { fallbackCalls++; }
      return fallbackComplete(req,);
    };

    primary.failOnCall = true;
    registerProvider("prognosis-primary", primary,);
    registerProvider("prognosis-fallback", fallback,);
    await upsertModelCapabilities(testDb, "prognosis-primary", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    await upsertModelCapabilities(testDb, "prognosis-fallback", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    const config = makeConfig();
    config.generation.defaultProvider = "prognosis-primary";
    config.generation.defaultModels = { "prognosis-primary": "mock-model", "prognosis-fallback": "mock-model", };
    config.generation.providers.openaiCompatible = [
      {
        name: "prognosis-primary",
        label: "Primary",
        baseUrl: "https://api.example.com/v1",
        apiKey: "k",
        model: "mock-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: true,
        models: {},
        tokensPerDay: 1000,
      },
      {
        name: "prognosis-fallback",
        label: "Fallback",
        baseUrl: "https://api.example.com/v1",
        apiKey: "k",
        model: "mock-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: true,
        models: {},
      },
    ];

    try {
      // Runs FIRST in the file: the instance-pool ledger is still fresh, so
      // the primary has a ~1000-token/day headroom. 1200 Han codepoints
      // estimate ~1200+ assembled tokens under the script-aware weights,
      // so prognosis drops the capped primary before dispatch. The old
      // ceil(chars/4) read ~(1200 + small history)/4 < 1000 and would have
      // attempted (and burned) the capped primary first — this test fails
      // if the estimator regresses to chars/4.
      const cjk = "\u4e2d".repeat(1200,);
      expect(estimateTokensForPrompt([{ content: cjk, },],),).toBe(1200,);

      const chatId = await seedChat(testDb, { id: "chat-prognosis-cjk", },);
      const actorId = await seedActor(testDb, {
        id: "actor-prognosis-cjk",
        system_prompt: cjk,
      },);

      const msgId = await seedMessage(testDb, chatId, actorId, { status: "confirmed", },);
      const res = await handleGenerate({
        body: makeRequest({
          chatId,
          actorId,
          parentMessageId: msgId,
          idempotencyKey: `d5-cjk-${randomUUID()}`,
          stream: false,
        },),
        database: testDb,
        config,
        userId: "user-1",
      },);

      expect(res.status,).toBe(200,);
      expect(primaryCalls,).toBe(0,);
      expect(fallbackCalls,).toBe(1,);
    } finally {
      unregisterProvider("prognosis-primary",);
      unregisterProvider("prognosis-fallback",);
    }
  });
},);

describeReal("handleGenerate — D5 prognosis over assembled prompt", () => {
  test("assembled system prompt inflates the estimate past a capped candidate headroom; tiny explicit prompt does not", async () => {
    const primary = new MockLLMProvider();
    const fallback = new MockLLMProvider();
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const primaryComplete = primary.complete.bind(primary,);
    // Count only main dispatches: prompt assembly also fires aux calls
    // (e.g. memory extraction) at the default provider.
    primary.complete = async (req,) => {
      if (req.auxTask === undefined) { primaryCalls++; }
      return primaryComplete(req,);
    };

    const fallbackComplete = fallback.complete.bind(fallback,);
    fallback.complete = async (req,) => {
      if (req.auxTask === undefined) { fallbackCalls++; }
      return fallbackComplete(req,);
    };

    primary.failOnCall = true;
    registerProvider("prognosis-primary", primary,);
    registerProvider("prognosis-fallback", fallback,);
    // Large context window: the assembler budget derives from it, so
    // the long system prompt below is neither dropped nor compacted
    // (compaction would dispatch an aux summary call to the primary
    // and pollute the call counts this test asserts on).
    await upsertModelCapabilities(testDb, "prognosis-primary", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    await upsertModelCapabilities(testDb, "prognosis-fallback", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    // 200 tokens of headroom under the 1000/day cap (the pool filter
    // reads the instance pool; see buildFailoverList).
    sharedTokenLedger.record({
      scope: INSTANCE_POOL,
      provider: "prognosis-primary",
      model: "mock-model",
      tokens: 800,
    },);

    const config = makeConfig();
    config.generation.defaultProvider = "prognosis-primary";
    config.generation.defaultModels = { "prognosis-primary": "mock-model", "prognosis-fallback": "mock-model", };
    config.generation.providers.openaiCompatible = [
      {
        name: "prognosis-primary",
        label: "Primary",
        baseUrl: "https://api.example.com/v1",
        apiKey: "k",
        model: "mock-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: true,
        models: {},
        tokensPerDay: 1000,
      },
      {
        name: "prognosis-fallback",
        label: "Fallback",
        baseUrl: "https://api.example.com/v1",
        apiKey: "k",
        model: "mock-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: true,
        models: {},
      },
    ];

    try {
      // Control: explicit tiny prompt — assembled == raw, estimate ~1
      // token fits the headroom, so the capped primary is attempted
      // (and fails), then the uncapped fallback serves the turn.
      const controlChat = await seedChat(testDb, { id: "chat-prognosis-control", },);
      const controlActor = await seedActor(testDb, { id: "actor-prognosis-control", },);
      const controlMsg = await seedMessage(testDb, controlChat, controlActor,);
      const controlRes = await handleGenerate({
        body: makeRequest({
          chatId: controlChat,
          actorId: controlActor,
          parentMessageId: controlMsg,
          prompt: [{ role: "user" as const, content: "Hi", },],
          stream: false,
        },),
        database: testDb,
        config,
        userId: "user-1",
      },);

      expect(controlRes.status,).toBe(200,);
      expect(primaryCalls,).toBe(1,);
      expect(fallbackCalls,).toBe(1,);

      // Assembled path: no explicit prompt, long actor system prompt.
      // The assembled messages (system + history + ...) far exceed the
      // 200-token headroom, so prognosis drops the capped primary
      // before dispatch — its complete() is never called again.
      const chatId = await seedChat(testDb, { id: "chat-prognosis-assembled", },);
      const actorId = await seedActor(testDb, {
        id: "actor-prognosis-assembled",
        system_prompt: "s".repeat(4000,),
      },);

      const msgId = await seedMessage(testDb, chatId, actorId, { status: "confirmed", },);
      const res = await handleGenerate({
        body: makeRequest({
          chatId,
          actorId,
          parentMessageId: msgId,
          // Distinct key: completed keys are single-use (the control
          // call above consumed the default "idemp-1").
          idempotencyKey: `d5-assembled-${randomUUID()}`,
          stream: false,
        },),
        database: testDb,
        config,
        userId: "user-1",
      },);

      expect(res.status,).toBe(200,);
      expect(primaryCalls,).toBe(1,);
      expect(fallbackCalls,).toBe(2,);
    } finally {
      unregisterProvider("prognosis-primary",);
      unregisterProvider("prognosis-fallback",);
    }
  });
},);

describeReal("handleGenerate — D5 prognosis over assembled prompt (CJK)", () => {
  test("a CJK-heavy assembled prompt exceeds the headroom under the script-aware estimate where ceil(chars/4) would have admitted the capped primary", async () => {
    const primary = new MockLLMProvider();
    const fallback = new MockLLMProvider();
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const primaryComplete = primary.complete.bind(primary,);
    primary.complete = async (req,) => {
      if (req.auxTask === undefined) { primaryCalls++; }
      return primaryComplete(req,);
    };

    const fallbackComplete = fallback.complete.bind(fallback,);
    fallback.complete = async (req,) => {
      if (req.auxTask === undefined) { fallbackCalls++; }
      return fallbackComplete(req,);
    };

    primary.failOnCall = true;
    registerProvider("prognosis-primary", primary,);
    registerProvider("prognosis-fallback", fallback,);
    await upsertModelCapabilities(testDb, "prognosis-primary", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    await upsertModelCapabilities(testDb, "prognosis-fallback", [
      { id: "mock-model", contextWindow: 128_000, maxOutput: 1024, },
    ],);

    const config = makeConfig();
    config.generation.defaultProvider = "prognosis-primary";
    config.generation.defaultModels = { "prognosis-primary": "mock-model", "prognosis-fallback": "mock-model", };
    config.generation.providers.openaiCompatible = [
      {
        name: "prognosis-primary",
        label: "Primary",
        baseUrl: "https://api.example.com/v1",
        apiKey: "k",
        model: "mock-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: true,
        models: {},
        tokensPerDay: 1000,
      },
      {
        name: "prognosis-fallback",
        label: "Fallback",
        baseUrl: "https://api.example.com/v1",
        apiKey: "k",
        model: "mock-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: true,
        models: {},
      },
    ];

    try {
      // 500 Han codepoints: the script-aware estimate is ~500 tokens + the
      // small seeded history — far above the ~200-token headroom (the
      // sibling test above already recorded 800 of the 1000/day cap), so
      // prognosis drops the capped primary before dispatch. The old
      // ceil(chars/4) read ~130-175 and would have attempted (and burned)
      // the capped primary first.
      const cjk = "\u4e2d".repeat(500,);
      expect(estimateTokensForPrompt([{ content: cjk, },],),).toBe(500,);

      const chatId = await seedChat(testDb, { id: "chat-prognosis-cjk", },);
      const actorId = await seedActor(testDb, {
        id: "actor-prognosis-cjk",
        system_prompt: cjk,
      },);

      const msgId = await seedMessage(testDb, chatId, actorId, { status: "confirmed", },);
      const res = await handleGenerate({
        body: makeRequest({
          chatId,
          actorId,
          parentMessageId: msgId,
          idempotencyKey: `d5-cjk-${randomUUID()}`,
          stream: false,
        },),
        database: testDb,
        config,
        userId: "user-1",
      },);

      expect(res.status,).toBe(200,);
      expect(primaryCalls,).toBe(0,);
      expect(fallbackCalls,).toBe(1,);
    } finally {
      unregisterProvider("prognosis-primary",);
      unregisterProvider("prognosis-fallback",);
    }
  });
},);
