// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { Database, } from "bun:sqlite";
import { afterAll, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { ModelRole, } from "../db/enums-core/flags";
import { createSqliteDialect, } from "../db/index";
import type { DB, } from "../db/schema";
import { registerProvider, unregisterProvider, } from "../generation/providers/registry";
import type { GenerateRequest, GenerateResponse, LLMProvider, } from "../generation/providers/types";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertModelRoleOverrides, } from "../test-utils/insert-helpers";
import {
  callAux,
  GM_TOOL_DETECTION_PROMPT,
  INTENT_CLASSIFIER_PROMPT,
  MEMORY_EXTRACTION_PROMPT,
  NSFW_POLICY_LEVELS_PROMPT,
  NSFW_POLICY_PROMPT,
  TRANSITION_CLASSIFIER_PROMPT,
} from "./index";
import type { AuxCallOptions, AuxCallResult, AuxTaskName, } from "./types";

// ── prompt exports ────────────────────────────────────────────

describe("aux-pipeline prompts", () => {
  const PROMPTS: Array<{ name: string; val: string }> = [
    { name: "GM_TOOL_DETECTION_PROMPT", val: GM_TOOL_DETECTION_PROMPT, },
    { name: "INTENT_CLASSIFIER_PROMPT", val: INTENT_CLASSIFIER_PROMPT, },
    { name: "MEMORY_EXTRACTION_PROMPT", val: MEMORY_EXTRACTION_PROMPT, },
    { name: "NSFW_POLICY_LEVELS_PROMPT", val: NSFW_POLICY_LEVELS_PROMPT, },
    { name: "NSFW_POLICY_PROMPT", val: NSFW_POLICY_PROMPT, },
    { name: "TRANSITION_CLASSIFIER_PROMPT", val: TRANSITION_CLASSIFIER_PROMPT, },
  ];

  for (const p of PROMPTS) {
    test(`${p.name} is a non-empty string`, () => {
      expect(p.val,).toBeString();
      expect(p.val.length,).toBeGreaterThan(0,);
    });
  }

  test("all prompts are distinct", () => {
    const vals = PROMPTS.map((p,) => p.val);
    const seen: string[] = [];
    for (const v of vals) {
      if (!seen.includes(v,)) { seen.push(v,); }
    }

    expect(seen.length,).toBe(vals.length,);
  });
});

// ── types ────────────────────────────────────────────────────

describe("aux-pipeline types", () => {
  test("AuxTaskName covers all five known tasks", () => {
    const tasks: AuxTaskName[] = ["transition", "intent", "memory", "nsfw", "gm-tool",];
    expect(tasks.length,).toBe(5,);
  });

  test("AuxCallOptions partial shape", () => {
    const opts: AuxCallOptions = {};
    expect(opts.role,).toBeUndefined();
    expect(opts.timeoutMs,).toBeUndefined();
    expect(opts.userId,).toBeUndefined();
  });

  test("AuxCallResult complete shape", () => {
    const r: AuxCallResult = {
      content: "x",
      model: "m",
      provider: "p",
      latencyMs: 1,
      promptTokens: 0,
      completionTokens: 0,
    };

    expect(r.content,).toBe("x",);
    expect(r.latencyMs,).toBeGreaterThanOrEqual(0,);
  });
});

// ── callAux graceful degradation ─────────────────────────────

// ── classifier-role routing ──────────────────────────────────

/** Minimal Config stub sufficient for resolveModelRole + BYO resolution. */
function makeAuxConfig(): Parameters<typeof callAux>[1] {
  return {
    generation: {
      defaultProvider: "mock",
      defaultModels: {},
      providers: { openaiCompatible: [], },
    },
    byoKey: { enabled: false, encryptionKey: null, },
  } as unknown as Parameters<typeof callAux>[1];
}

/** Stub provider that records each requested model and returns a fixed body. */
function makeCapturingProvider(requested: string[],): LLMProvider {
  const response = (req: GenerateRequest,): GenerateResponse => {
    requested.push(req.model,);
    return {
      content: '{"rating":"sfw"}',
      finishReason: "stop",
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
    };
  };

  return {
    capabilities: {
      type: "openai-compatible",
      label: "Stub",
      text: true,
      image: false,
      embeddings: false,
      streaming: false,
      tools: false,
      thinking: false,
    },
    complete: async (req: GenerateRequest,) => response(req,),
    stream: async (req: GenerateRequest, _handler: never,) => response(req,),
    healthCheck: async () => ({ status: "ok", model: "mock", }),
    listModels: async () => [],
  };
}

describe("callAux classifier-role routing", () => {
  afterAll(() => {
    unregisterProvider("mock",);
  },);

  test("classifier-preferring task uses configured classifier model", async () => {
    const testDb = await createTestDb();
    await insertModelRoleOverrides(testDb.db, "mock", "mock-classifier-model", { role: ModelRole.Classifier, },);
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    const result = await callAux(
      "intent",
      makeAuxConfig(),
      testDb.db,
      [{ role: "user", content: "ping", },],
    );

    expect(result,).not.toBeNull();
    expect(result?.model,).toBe("mock-classifier-model",);
    expect(requested,).toEqual(["mock-classifier-model",],);
    await testDb.db.destroy();
  });

  test("unconfigured classifier falls back to auxiliary model", async () => {
    const testDb = await createTestDb();
    await insertModelRoleOverrides(testDb.db, "mock", "mock-aux-model", { role: ModelRole.Auxiliary, },);
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    const result = await callAux(
      "transition",
      makeAuxConfig(),
      testDb.db,
      [{ role: "user", content: "ping", },],
    );

    expect(result,).not.toBeNull();
    expect(result?.model,).toBe("mock-aux-model",);
    expect(requested,).toEqual(["mock-aux-model",],);
    await testDb.db.destroy();
  });

  test("explicit opts.role wins over classifier preference", async () => {
    const testDb = await createTestDb();
    await insertModelRoleOverrides(testDb.db, "mock", "mock-classifier-model", { role: ModelRole.Classifier, },);
    await insertModelRoleOverrides(testDb.db, "mock", "mock-caption-model", { role: ModelRole.Captioning, },);
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    const result = await callAux(
      "intent",
      makeAuxConfig(),
      testDb.db,
      [{ role: "user", content: "ping", },],
      { role: ModelRole.Captioning, },
    );

    expect(result,).not.toBeNull();
    expect(result?.model,).toBe("mock-caption-model",);
    expect(requested,).toEqual(["mock-caption-model",],);
    await testDb.db.destroy();
  });

  test("moderation task resolves Classifier when configured, Auxiliary when not", async () => {
    const configuredDb = await createTestDb();
    await insertModelRoleOverrides(configuredDb.db, "mock", "mock-classifier-model", { role: ModelRole.Classifier, },);
    const requestedConfigured: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requestedConfigured,),);
    const configured = await callAux(
      "moderation",
      makeAuxConfig(),
      configuredDb.db,
      [{ role: "user", content: "ping", },],
    );

    expect(configured?.model,).toBe("mock-classifier-model",);
    expect(requestedConfigured,).toEqual(["mock-classifier-model",],);
    await configuredDb.db.destroy();

    const unconfiguredDb = await createTestDb();
    await insertModelRoleOverrides(unconfiguredDb.db, "mock", "mock-aux-model", { role: ModelRole.Auxiliary, },);
    const requestedUnconfigured: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requestedUnconfigured,),);
    const unconfigured = await callAux(
      "moderation",
      makeAuxConfig(),
      unconfiguredDb.db,
      [{ role: "user", content: "ping", },],
    );

    expect(unconfigured?.model,).toBe("mock-aux-model",);
    expect(requestedUnconfigured,).toEqual(["mock-aux-model",],);
    await unconfiguredDb.db.destroy();
  });

  test("timeout aborts the in-flight provider call", async () => {
    const testDb = await createTestDb();
    await insertModelRoleOverrides(testDb.db, "mock", "mock-aux-model", { role: ModelRole.Auxiliary, },);
    const aborted = Promise.withResolvers<void>();
    let seenSignal: AbortSignal | undefined;
    const provider: LLMProvider = {
      capabilities: {
        type: "openai-compatible",
        label: "Stub",
        text: true,
        image: false,
        embeddings: false,
        streaming: false,
        tools: false,
        thinking: false,
      },
      complete: (request: GenerateRequest,) => {
        seenSignal = request.signal;
        return new Promise<GenerateResponse>((_, reject,) => {
          request.signal?.addEventListener("abort", () => {
            aborted.resolve();
            reject(new Error("aborted",),);
          }, { once: true, },);
        },);
      },
      stream: async (_request: GenerateRequest, _handler: never,) => {
        throw new Error("stream unused",);
      },
      healthCheck: async () => ({ status: "ok", model: "mock", }),
      listModels: async () => [],
    };

    unregisterProvider("mock",);
    registerProvider("mock", provider,);
    try {
      const result = await callAux(
        "transition",
        makeAuxConfig(),
        testDb.db,
        [{ role: "user", content: "ping", },],
        { timeoutMs: 20, },
      );

      expect(result,).toBeNull();
      await aborted.promise;
      expect(seenSignal?.aborted,).toBe(true,);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });
});

describe("callAux pool adoption (Slice 7)", () => {
  afterAll(() => {
    unregisterProvider("mock",);
    unregisterProvider("codex",);
  },);

  /** Seed one aux.call telemetry row keyed by task/provider/model. */
  async function seedTelemetry(
    db: Awaited<ReturnType<typeof createTestDb>>["db"],
    data: Record<string, unknown>,
  ): Promise<void> {
    await db.insertInto("telemetry_events",).values({
      id: crypto.randomUUID(),
      event_type: "aux.call",
      source: "server",
      event_data: JSON.stringify(data,),
      created_at: new Date().toISOString(),
    },).execute();
  }

  test("callAux returns null when all candidates ToS-denied", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("codex",);
    registerProvider("codex", makeCapturingProvider(requested,),);
    try {
      // codex (no configured instance proving api-key auth) classifies
      // coding-plan-restricted; with no admin ack in force both the
      // classifier and auxiliary candidates are codex => pool empties.
      await insertModelRoleOverrides(testDb.db, "codex", "codex-model", { role: ModelRole.Auxiliary, },);
      const result = await callAux(
        "transition",
        makeAuxConfig(),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result,).toBeNull();
      expect(requested,).toEqual([],);
    } finally {
      unregisterProvider("codex",);
      await testDb.db.destroy();
    }
  });

  test("callAux skips gated-unacknowledged candidate to next role", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    unregisterProvider("codex",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    registerProvider("codex", makeCapturingProvider(requested,),);
    try {
      await insertModelRoleOverrides(testDb.db, "codex", "codex-classifier-model", { role: ModelRole.Classifier, },);
      await insertModelRoleOverrides(testDb.db, "mock", "mock-aux-model", { role: ModelRole.Auxiliary, },);
      const result = await callAux(
        "intent",
        makeAuxConfig(),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result?.model,).toBe("mock-aux-model",);
      expect(requested,).toEqual(["mock-aux-model",],);
    } finally {
      unregisterProvider("mock",);
      unregisterProvider("codex",);
      await testDb.db.destroy();
    }
  });

  test("callAux prefers candidate with best recent success for task", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    try {
      await insertModelRoleOverrides(testDb.db, "mock", "mock-classifier-model", { role: ModelRole.Classifier, },);
      await insertModelRoleOverrides(testDb.db, "mock", "mock-aux-model", { role: ModelRole.Auxiliary, },);
      // Classifier candidate (first by role preference) has only failures;
      // auxiliary candidate has recent successes => scorer picks auxiliary.
      for (let i = 0; i < 3; i++) {
        await seedTelemetry(testDb.db, {
          task: "intent",
          provider: "mock",
          model: "mock-classifier-model",
          success: false,
          latencyMs: 900,
        },);

        await seedTelemetry(testDb.db, {
          task: "intent",
          provider: "mock",
          model: "mock-aux-model",
          success: true,
          latencyMs: 50,
        },);
      }

      const result = await callAux(
        "intent",
        makeAuxConfig(),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result?.model,).toBe("mock-aux-model",);
      expect(requested,).toEqual(["mock-aux-model",],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });

  test("callAux explicit role pin bypasses scorer", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    try {
      await insertModelRoleOverrides(testDb.db, "mock", "mock-classifier-model", { role: ModelRole.Classifier, },);
      await insertModelRoleOverrides(testDb.db, "mock", "mock-aux-model", { role: ModelRole.Auxiliary, },);
      for (let i = 0; i < 3; i++) {
        await seedTelemetry(testDb.db, {
          task: "intent",
          provider: "mock",
          model: "mock-aux-model",
          success: true,
          latencyMs: 10,
        },);
      }

      const result = await callAux(
        "intent",
        makeAuxConfig(),
        testDb.db,
        [{ role: "user", content: "ping", },],
        { role: ModelRole.Classifier, },
      );

      expect(result?.model,).toBe("mock-classifier-model",);
      expect(requested,).toEqual(["mock-classifier-model",],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });
});

describe("callAux model-level expansion (Item 8)", () => {
  afterAll(() => {
    unregisterProvider("mock",);
    unregisterProvider("codex",);
  },);

  /** Config whose mock instance exposes the given `models` keys. */
  function makeModelConfig(models: string[],): Parameters<typeof callAux>[1] {
    return {
      generation: {
        defaultProvider: "mock",
        defaultModels: {},
        providers: {
          openaiCompatible: [{
            name: "mock",
            models: Object.fromEntries(
              models.map((m,) => [m, { contextLimit: 1000, maxOutput: 100, },]),
            ),
          },],
        },
      },
      byoKey: { enabled: false, encryptionKey: null, },
    } as unknown as Parameters<typeof callAux>[1];
  }

  async function seedTelemetry(
    db: Awaited<ReturnType<typeof createTestDb>>["db"],
    data: Record<string, unknown>,
  ): Promise<void> {
    await db.insertInto("telemetry_events",).values({
      id: crypto.randomUUID(),
      event_type: "aux.call",
      source: "server",
      event_data: JSON.stringify(data,),
      created_at: new Date().toISOString(),
    },).execute();
  }

  /** Capturing provider that throws for models in `failing`. */
  function makeFlakyProvider(requested: string[], failing: ReadonlySet<string>,): LLMProvider {
    const base = makeCapturingProvider(requested,);
    return {
      ...base,
      complete: async (req: GenerateRequest,) => {
        if (failing.has(req.model,)) {
          requested.push(req.model,);
          throw new Error(`model ${req.model} unavailable`,);
        }

        return base.complete(req,);
      },
    };
  }

  test("expands instance models and orders them by telemetry", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    try {
      await insertModelRoleOverrides(testDb.db, "mock", "mock-a", { role: ModelRole.Auxiliary, },);
      for (let i = 0; i < 3; i++) {
        await seedTelemetry(testDb.db, {
          task: "transition",
          provider: "mock",
          model: "mock-a",
          success: false,
          latencyMs: 900,
        },);

        await seedTelemetry(testDb.db, {
          task: "transition",
          provider: "mock",
          model: "mock-b",
          success: true,
          latencyMs: 50,
        },);
      }

      const result = await callAux(
        "transition",
        makeModelConfig(["mock-a", "mock-b",],),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result?.model,).toBe("mock-b",);
      expect(requested,).toEqual(["mock-b",],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });

  test("failing first model is skipped to the next model, not fail-null", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeFlakyProvider(requested, new Set(["mock-a",],),),);
    try {
      await insertModelRoleOverrides(testDb.db, "mock", "mock-a", { role: ModelRole.Auxiliary, },);

      const result = await callAux(
        "transition",
        makeModelConfig(["mock-a", "mock-b",],),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result?.model,).toBe("mock-b",);
      expect(requested,).toEqual(["mock-a", "mock-b",],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });

  test("gated classifier candidate is skipped to next expanded model", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    unregisterProvider("codex",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    registerProvider("codex", makeCapturingProvider(requested,),);
    try {
      await insertModelRoleOverrides(testDb.db, "codex", "codex-model", { role: ModelRole.Classifier, },);
      await insertModelRoleOverrides(testDb.db, "mock", "mock-a", { role: ModelRole.Auxiliary, },);
      for (let i = 0; i < 3; i++) {
        await seedTelemetry(testDb.db, {
          task: "intent",
          provider: "mock",
          model: "mock-b",
          success: true,
          latencyMs: 50,
        },);
      }

      const result = await callAux(
        "intent",
        makeModelConfig(["mock-a", "mock-b",],),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result?.model,).toBe("mock-b",);
      expect(requested,).toEqual(["mock-b",],);
    } finally {
      unregisterProvider("mock",);
      unregisterProvider("codex",);
      await testDb.db.destroy();
    }
  });

  test("per-call provider/model pin bypasses expansion and scoring", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    try {
      for (let i = 0; i < 3; i++) {
        await seedTelemetry(testDb.db, {
          task: "transition",
          provider: "mock",
          model: "mock-b",
          success: true,
          latencyMs: 10,
        },);
      }

      const result = await callAux(
        "transition",
        makeModelConfig(["mock-a", "mock-b",],),
        testDb.db,
        [{ role: "user", content: "ping", },],
        { provider: "mock", model: "mock-a", },
      );

      expect(result?.model,).toBe("mock-a",);
      expect(requested,).toEqual(["mock-a",],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });

  test("returns null when every expanded model fails", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeFlakyProvider(requested, new Set(["mock-a", "mock-b",],),),);
    try {
      await insertModelRoleOverrides(testDb.db, "mock", "mock-a", { role: ModelRole.Auxiliary, },);

      const result = await callAux(
        "transition",
        makeModelConfig(["mock-a", "mock-b",],),
        testDb.db,
        [{ role: "user", content: "ping", },],
      );

      expect(result,).toBeNull();
      expect(requested,).toEqual(["mock-a", "mock-b",],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });
});

describe("callAux graceful failure", () => {
  test("returns null when no model role is resolved", async () => {
    // Minimal in-memory DB + empty config: resolveModelRole returns null.
    // BUG-callaux: if resolveModelRole throws instead, this test fails and
    // documents the regression (empty config.generation must not crash).
    const sqlite = new Database(":memory:",);
    const dialect = createSqliteDialect(sqlite,);
    const db = new Kysely<DB>({ dialect, },);
    const config = {} as Parameters<typeof callAux>[1];
    const result = await callAux(
      "transition",
      config,
      db,
      [{ role: "user", content: "ping", },],
    );

    expect(result,).toBeNull();
    await db.destroy();
  });
});

describe("callAux BYO decrypt failure", () => {
  const AUX_USER = "fks-aux-user";

  /** BYO enabled with one opt-in provider, so a stored key is attempted. */
  function makeByoAuxConfig(): Parameters<typeof callAux>[1] {
    return {
      ...makeAuxConfig(),
      generation: {
        defaultProvider: "mock",
        defaultModels: {},
        providers: {
          openaiCompatible: [{
            name: "mock",
            label: "mock",
            baseUrl: "http://mock.invalid/v1",
            model: "m",
            timeout: 1000,
            retries: 0,
            allowUserApiKey: true,
            models: {},
          },],
        },
      },
      byoKey: { enabled: true, encryptionKey: "fks-aux-secret", },
    } as unknown as Parameters<typeof callAux>[1];
  }

  test("an undecryptable stored key aborts before any vendor call", async () => {
    const testDb = await createTestDb();
    const requested: string[] = [];
    unregisterProvider("mock",);
    registerProvider("mock", makeCapturingProvider(requested,),);
    try {
      await testDb.db.insertInto("users",).values({
        id: AUX_USER,
        username: AUX_USER,
        display_name: "Aux User",
        role: "user",
        status: "active",
        settings: "{}",
      },).execute();

      await testDb.db.insertInto("user_api_keys",).values({
        id: crypto.randomUUID(),
        user_id: AUX_USER,
        provider_name: "mock",
        api_key_encrypted: "not-a-ciphertext",
      },).execute();

      await insertModelRoleOverrides(testDb.db, "mock", "mock-aux-model", {
        role: ModelRole.Auxiliary,
      },);

      const result = await callAux(
        "intent",
        makeByoAuxConfig(),
        testDb.db,
        [{ role: "user", content: "ping", },],
        { userId: AUX_USER, },
      );

      expect(result,).toBeNull();
      expect(requested,).toEqual([],);
    } finally {
      unregisterProvider("mock",);
      await testDb.db.destroy();
    }
  });
});
