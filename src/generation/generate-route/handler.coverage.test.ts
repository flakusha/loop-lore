// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for two `handleGenerate` wiring points that the main
 * generate-route suite never exercises:
 *
 * 1. Effort-classifier wiring (handler.ts — `resolveEffortOverride` between
 *    tracking and provider-request build): flag on + classifier role → the
 *    decision transport is called once with the assembled turn text and its
 *    result lands on the provider request's `reasoningEffort` /
 *    `reasoningBudget`; flag off / explicit request effort / classifier
 *    failure → no call and the request keeps the configured defaults
 *    (documented contract: "Null on any gap keeps the configured defaults
 *    silently").
 *
 * 2. Harness `turn_id` stamping (handler.ts — `harnessContext` spread onto
 *    the provider request): the exec-log context carries `turnId ===`
 *    attemptId, which equals the single `generation_attempts` row and the
 *    response's `attemptId` — so every exec-log line of the turn lands on
 *    one node.
 *
 * The classifier transport is a real loopback HTTP server (the production
 * transport hard-codes `callDecisionModel`, which is loopback-only by
 * design); no external network, no module mocks. Deterministic: scripted
 * responses, no sleeps, fresh DB + registry per test.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { resolveEffortOverride, } from "../../aux-pipeline/effort-classifier";
import type { Config, } from "../../config/schema";
import { configSchema, } from "../../config/schema-class";
import { setTestDatabase, } from "../../db/index";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, resetTestDb, } from "../../test-utils/create-test-db";
import { MockLLMProvider, } from "../../test-utils/mock-provider";
import { handleGenerate, } from "../generate-route";
import { harnessContext, } from "../providers/harness-context";
import { getProvider, registerProvider, unregisterProvider, } from "../providers/registry";
import type {
  GenerateRequest as ProviderRequest,
  GenerateResponse,
  LLMProvider,
  ProviderCapabilities,
  StreamHandler,
} from "../providers/types";
import { INTERACTIVE_TURN, } from "../routing/task-signal";

// ── Recording provider ────────────────────────────────────────

const RECORDING_CAPABILITIES: ProviderCapabilities = {
  type: "openai-compatible",
  label: "Recording LLM",
  text: true,
  image: false,
  embeddings: false,
  streaming: true,
  tools: false,
  thinking: false,
};

/** Provider that records every dispatched request, then delegates to the mock. */
class RecordingProvider implements LLMProvider {
  readonly capabilities = RECORDING_CAPABILITIES;
  readonly completeCalls: ProviderRequest[] = [];
  readonly streamCalls: ProviderRequest[] = [];
  private readonly inner = new MockLLMProvider();

  async complete(req: ProviderRequest,): Promise<GenerateResponse> {
    this.completeCalls.push(req,);
    return this.inner.complete(req,);
  }

  async stream(req: ProviderRequest, handler: StreamHandler,): Promise<GenerateResponse> {
    this.streamCalls.push(req,);
    return this.inner.stream(req, handler,);
  }

  healthCheck() {
    return this.inner.healthCheck();
  }

  listModels() {
    return this.inner.listModels();
  }
}

// ── Test DB ────────────────────────────────────────────────────

let testDb: Kysely<DB>;
let testSqlite: Database;
let provider: RecordingProvider;

beforeAll(async () => {
  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
},);

// ── Seed helpers (mirror generate-route.test.ts) ───────────────

async function seedChat(db: Kysely<DB>, id = randomUUID(),): Promise<string> {
  await db.insertInto("chats",).values({
    id,
    name: "Test Chat",
    type: "direct",
    mode: "direct",
    created_by: "user-1",
  },).execute();

  await db.insertInto("chat_owners",).values({ chat_id: id, user_id: "user-1", },).execute();
  return id;
}

async function seedActor(db: Kysely<DB>, id = randomUUID(),): Promise<string> {
  await db.insertInto("actors",).values({
    id,
    actor_type: "character",
    display_name: "Bot",
    agent_type: "ai",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  return id;
}

async function seedMessage(db: Kysely<DB>, chatId: string, actorId: string,): Promise<string> {
  const id = randomUUID();
  await db.insertInto("chat_participants",).values({ chat_id: chatId, actor_id: actorId, },).execute();
  await db.insertInto("messages",).values({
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
  },).execute();

  return id;
}

// ── Config helpers ─────────────────────────────────────────────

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

/** Base config plus the effort-classifier flag and a classifier model role. */
function makeClassifierConfig(decisionBaseUrl: string, enabled = true,): Config {
  const config = makeConfig();
  config.generation.providers.openaiCompatible = [{
    name: "decision-provider",
    label: "Decision",
    baseUrl: decisionBaseUrl,
    model: "decision-model",
    timeout: 500,
    retries: 0,
    allowUserApiKey: false,
    models: {},
  },];

  config.generation.modelRoles = {
    ...config.generation.modelRoles,
    classifier: { provider: "decision-provider", model: "decision-model", },
  };

  config.generation.effortClassifier = { ...config.generation.effortClassifier, enabled, };
  return config;
}

// ── Decision-model loopback transport (real production path) ────

interface CapturedDecisionRequest {
  model: string;
  state: Array<{ role: string; content: string }>;
  questions: Record<string, unknown>;
}

let decisionServer: ReturnType<typeof Bun.serve> | null = null;
const decisionRequests: CapturedDecisionRequest[] = [];
let decisionScript: Array<{ status: number; body: unknown }> = [];

/** Valid systemone answer: effort "high" + budget score 2 (medium band). */
function goldenDecisionBody(model = "decision-model",): unknown {
  return {
    model,
    answers: {
      effort_level: {
        type: "choice",
        choice: "high",
        probabilities: { off: 0, low: 0, medium: 0, high: 1, },
        confidence: 0.9,
      },
      effort_budget: {
        type: "score",
        score: 2,
        probabilities: { "1": 0.1, "2": 0.6, "3": 0.3, },
      },
    },
    usage: { prompt_tokens: 10, completion_tokens: 5, },
  };
}

function decisionBaseUrl(): string {
  return `http://127.0.0.1:${decisionServer?.port}/v1`;
}

beforeAll(() => {
  decisionServer = Bun.serve({
    port: 0,
    async fetch(req,) {
      const url = new URL(req.url,);
      if (!url.pathname.endsWith("/systemone",)) {
        return new Response("not found", { status: 404, },);
      }

      decisionRequests.push(await req.json() as CapturedDecisionRequest,);
      const scripted = decisionScript.shift();
      if (scripted !== undefined) {
        return new Response(JSON.stringify(scripted.body,), {
          status: scripted.status,
          headers: { "content-type": "application/json", },
        },);
      }

      return new Response(JSON.stringify(goldenDecisionBody(),), {
        status: 200,
        headers: { "content-type": "application/json", },
      },);
    },
  },);
},);

// ── Setup ──────────────────────────────────────────────────────

beforeEach(async () => {
  createLogger({ level: "error", },);
  provider = new RecordingProvider();
  // The registry keeps the first instance registered under a name (same
  // handling as generate-route.test.ts): assign into it when present.
  const existing = getProvider("mock-provider",);
  if (existing) {
    Object.assign(existing, provider,);
  } else {
    registerProvider("mock-provider", provider,);
  }

  resetTestDb(testSqlite,);
  await testDb.insertInto("users",).values({
    id: "user-1",
    username: "test",
    display_name: "Test",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();

  setTestDatabase(testDb,);
  decisionRequests.length = 0;
  decisionScript = [];
},);

afterEach(() => {
  decisionScript = [];
},);

afterAll(() => {
  unregisterProvider("mock-provider",);
  setTestDatabase(null,);
  testSqlite.close();
  decisionServer?.stop(true,);
},);

// ── Request helper ─────────────────────────────────────────────

async function seedConversation(): Promise<{ chatId: string; actorId: string; msgId: string }> {
  const chatId = await seedChat(testDb,);
  const actorId = await seedActor(testDb,);
  const msgId = await seedMessage(testDb, chatId, actorId,);
  return { chatId, actorId, msgId, };
}

function makeBody(
  seeds: { chatId: string; actorId: string; msgId: string },
  overrides?: Partial<Record<string, unknown>>,
): Record<string, unknown> {
  return {
    chatId: seeds.chatId,
    parentMessageId: seeds.msgId,
    actorId: seeds.actorId,
    idempotencyKey: randomUUID(),
    prompt: [{ role: "user", content: "Test prompt", },],
    stream: false,
    ...overrides,
  };
}

// ── Effort-classifier wiring ───────────────────────────────────

describe("handleGenerate — effort classifier wiring", () => {
  test("flag on: classifier called once with the turn text and its result reaches the provider request", async () => {
    const seeds = await seedConversation();
    const config = makeClassifierConfig(decisionBaseUrl(),);
    const res = await handleGenerate({
      body: makeBody(seeds, { maxTokens: 512, },),
      database: testDb,
      config,
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);

    // Exactly one decision call, with the resolved classifier role and the
    // assembled turn text as the classification state.
    expect(decisionRequests.length,).toBe(1,);
    const decisionCall = decisionRequests[0]!;
    expect(decisionCall.model,).toBe("decision-model",);
    expect(decisionCall.state,).toEqual([{ role: "user", content: "Test prompt", },],);
    expect(Object.keys(decisionCall.questions,),).toContain("effort_level",);
    expect(Object.keys(decisionCall.questions,),).toContain("effort_budget",);

    // The override lands on the dispatched provider request: wire effort
    // plus a budget band derived from the resolved output budget.
    expect(provider.completeCalls.length,).toBe(1,);
    const req = provider.completeCalls[0]!;
    expect(req.params.reasoningEffort,).toBe("high",);
    if (req.params.reasoningBudget !== undefined) {
      expect(req.params.reasoningBudget,).toBe(Math.round(0.5 * req.params.maxTokens!,),);
    }
  });

  test("flag off: no classifier call, provider request keeps the defaults", async () => {
    const seeds = await seedConversation();
    const config = makeConfig(); // effortClassifier defaults to off
    const res = await handleGenerate({
      body: makeBody(seeds, { maxTokens: 512, },),
      database: testDb,
      config,
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    expect(decisionRequests.length,).toBe(0,);
    expect(provider.completeCalls.length,).toBe(1,);
    const req = provider.completeCalls[0]!;
    expect(req.params.reasoningEffort,).toBeUndefined();
    expect(req.params.reasoningBudget,).toBeUndefined();
  });

  test("classifier transport failure: no throw, defaults kept (null-override contract)", async () => {
    const seeds = await seedConversation();
    // The decision endpoint refuses — callDecisionModel resolves null on any
    // failure and the handler must keep the ungated request shape.
    decisionScript = [{ status: 500, body: { error: "refused", }, },];
    const config = makeClassifierConfig(decisionBaseUrl(),);
    const res = await handleGenerate({
      body: makeBody(seeds, { maxTokens: 512, },),
      database: testDb,
      config,
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    expect(decisionRequests.length,).toBe(1,);
    const req = provider.completeCalls[0]!;
    expect(req.params.reasoningEffort,).toBeUndefined();
    expect(req.params.reasoningBudget,).toBeUndefined();
  });

  test("explicit per-request reasoningEffort wins: classifier is not called", async () => {
    const seeds = await seedConversation();
    const config = makeClassifierConfig(decisionBaseUrl(),);
    const res = await handleGenerate({
      body: makeBody(seeds, { reasoningEffort: "medium", },),
      database: testDb,
      config,
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    expect(decisionRequests.length,).toBe(0,);
    const req = provider.completeCalls[0]!;
    expect(req.params.reasoningEffort,).toBe("medium",);
  });
});

// Direct resolveEffortOverride contract check for the "off" wire mapping:
// classifier level "off" must surface as llama.cpp per-request "none".
describe("resolveEffortOverride — wire mapping", () => {
  test("classifier level off maps to wire effort none, without a budget when maxTokens is missing", async () => {
    const config = makeClassifierConfig("http://127.0.0.1:9/v1",);
    const override = await resolveEffortOverride({
      config,
      messages: [{ role: "user", content: "Test prompt", },],
      call: async () => ({
        model: "decision-model",
        answers: {
          effort_level: {
            type: "choice",
            choice: "off",
            probabilities: { off: 1, low: 0, medium: 0, high: 0, },
          },
        },
        promptTokens: 1,
        completionTokens: 1,
      }),
    },);

    expect(override,).toEqual({ reasoningEffort: "none", },);
  });
});

// ── Group participant gate on manual route ─────────────────────
describe("handleGenerate — group participant gate", () => {
  async function seedOtherParticipant(chatId: string,): Promise<string> {
    const otherId = await seedActor(testDb,);
    await testDb.insertInto("chat_participants",).values({
      chat_id: chatId,
      actor_id: otherId,
    },).execute();

    return otherId;
  }

  test("group chat injects the other participants section", async () => {
    const seeds = await seedConversation();
    await testDb.updateTable("chats",).set({ type: "group", mode: "group", },).where("id", "=", seeds.chatId,)
      .execute();

    await seedOtherParticipant(seeds.chatId,);

    const res = await handleGenerate({
      body: makeBody(seeds, { prompt: undefined, },),
      database: testDb,
      config: makeConfig(),
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    expect(provider.completeCalls.length,).toBe(1,);
    const sent = provider.completeCalls[0]!.messages.map((m,) => m.content).join("\n",);
    expect(sent,).toContain("[Other Participants]",);
    expect(sent,).toContain("- Bot",);
  });

  test("direct chat does not inject the other participants section", async () => {
    const seeds = await seedConversation();
    await seedOtherParticipant(seeds.chatId,);

    const res = await handleGenerate({
      body: makeBody(seeds, { prompt: undefined, },),
      database: testDb,
      config: makeConfig(),
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    const sent = provider.completeCalls[0]!.messages.map((m,) => m.content).join("\n",);
    expect(sent,).not.toContain("[Other Participants]",);
  });
});

// ── Harness turn_id stamping ───────────────────────────────────

describe("handleGenerate — harness turn_id stamping", () => {
  test("non-streaming: provider request harness.turnId equals the attempt id (response + persisted row), stamped once", async () => {
    const seeds = await seedConversation();
    const res = await handleGenerate({
      body: makeBody(seeds,),
      database: testDb,
      config: makeConfig(),
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    const data = await res.json() as Record<string, unknown>;
    const attemptId = data.attemptId as string;
    expect(typeof attemptId,).toBe("string",);

    // Exactly one provider call, whose exec-log context is stamped with the
    // turn's correlation id and the generate-route task label.
    expect(provider.completeCalls.length,).toBe(1,);
    const harness = provider.completeCalls[0]!.harness as Record<string, unknown> | undefined;
    expect(harness,).toBeDefined();
    expect(harness?.turnId,).toBe(attemptId,);
    expect(harness?.task,).toBe("generate-route",);
    expect(harness?.taskType,).toBe(INTERACTIVE_TURN.taskType,);

    // The stamped id is the generation attempt persisted for this request —
    // exactly one attempt row carries it.
    const rows = await testDb
      .selectFrom("generation_attempts",)
      .select("id",)
      .where("id", "=", attemptId,)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]!.id,).toBe(attemptId,);
  });

  test("streaming: the dispatched stream request carries the same harness turn id", async () => {
    const seeds = await seedConversation();
    const res = await handleGenerate({
      body: makeBody(seeds, { stream: true, },),
      database: testDb,
      config: makeConfig(),
      userId: "user-1",
    },);

    expect(res.status,).toBe(200,);
    await res.text(); // drain the SSE body

    expect(provider.streamCalls.length,).toBe(1,);
    const harness = provider.streamCalls[0]!.harness as Record<string, unknown> | undefined;
    expect(harness?.turnId,).toEqual(expect.any(String,),);
    expect(harness?.task,).toBe("generate-route",);

    const attempts = await testDb
      .selectFrom("generation_attempts",)
      .select("id",)
      .where("id", "=", harness?.turnId as string,)
      .execute();

    expect(attempts.length,).toBe(1,);
  });

  test("harnessContext without a turn id: turnId stays undefined, no crash", () => {
    const ctx = harnessContext({ taskType: INTERACTIVE_TURN.taskType, task: "generate-route", },);
    expect(ctx.turnId,).toBeUndefined();
    expect(ctx.task,).toBe("generate-route",);
    expect("limitHitSink" in ctx,).toBe(false,);
    expect("rerouteBudget" in ctx,).toBe(false,);
  });
});
