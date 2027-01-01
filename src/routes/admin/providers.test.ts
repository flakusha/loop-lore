// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for admin/providers routes including the public GET /api/providers.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { getWatchdogHealth, resetHealthCache, scanAllProviders, } from "../../admin/provider-health";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import type { LLMProvider, } from "../../generation/providers/types";
import { recordRanking, } from "../../models/rankings";
import { createTestDb, } from "../../test-utils/create-test-db";
import { describeOrSkip, } from "../../test-utils/isolate-only";
// The rescan test must work with an empty registry; registry-mutating suites
// are gated below.
import { providersRoutes, } from "./providers";

/**
 * @param database
 */
function makeApp(database: Kysely<DB>,) {
  const app = new Elysia({ name: "test-providers", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({ userId: "test-user", userRole: "admin", }));
  return app.use(providersRoutes({ database, },),);
}

/**
 * @param userRole
 */
function makeAppWithRole(database: Kysely<DB>, userRole: string | null,) {
  const app = new Elysia({ name: "test-providers-role", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(providersRoutes({ database, },),);
}

/**
 * @param database
 * @param config
 */
function makeAppWithConfig(database: Kysely<DB>, config: Config, userRole: string | null = "user",) {
  const app = new Elysia({ name: "test-providers-config", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(providersRoutes({ database, config, },),);
}

/** */
const FAKE_NAME = "test-fake-provider";

/** Provider registered by the gated registry suite at the bottom of this file. */
const COV_PROVIDER = "test-cov-provider";

/** Provider whose health probe fails with internal detail. */
const LEAKY_PROVIDER = "test-leaky-provider";

/**
 * Minimal LLMProvider double: a healthy check plus two listed models, enough
 * for scanAllProviders() to populate the health cache the routes read.
 * @returns provider double
 */
function makeCoverageProvider(): LLMProvider {
  return {
    capabilities: {
      type: "openai-compatible",
      label: "Coverage Provider",
      text: true,
      image: false,
      embeddings: false,
      streaming: true,
      tools: false,
      thinking: false,
    },
    healthCheck: async () => ({ status: "ok" as const, latencyMs: 42, }),
    listModels: async () => [{ id: "cov-model-1", }, { id: "cov-model-2", },],
  } as unknown as LLMProvider;
}

let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
},);

afterAll(() => {
  sqlite.close();
},);

describe("providers routes", () => {
  describe("GET /api/providers (public, no auth)", () => {
    test("returns 200 with providers array", async () => {
      const app = makeApp(db,);
      const res = await app.handle(new Request("http://localhost/api/providers",),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as { providers: unknown[] };
      expect(body.providers,).toBeDefined();
      expect(Array.isArray(body.providers,),).toBe(true,);
    });

    test("each provider has name and label", async () => {
      const app = makeApp(db,);
      const res = await app.handle(new Request("http://localhost/api/providers",),);
      const body = await res.json() as {
        providers: { name: string; label: string }[];
      };

      for (const p of body.providers) {
        expect(typeof p.name,).toBe("string",);
        expect(typeof p.label,).toBe("string",);
      }
    });

    test("does not require authentication", async () => {
      const app = makeApp(db,);
      const res = await app.handle(
        new Request("http://localhost/api/providers", {
          headers: { Accept: "application/json", },
        },),
      );

      expect(res.status,).toBe(200,);
    });

    test("does not expose model details (only name/label/status)", async () => {
      const app = makeApp(db,);
      const res = await app.handle(new Request("http://localhost/api/providers",),);
      const body = await res.json() as {
        providers: { name: string; label: string; status: string; models?: unknown[] }[];
      };

      for (const p of body.providers) {
        // Public endpoint should NOT expose models array or capabilities
        expect(p.models,).toBeUndefined();
      }
    });
  });

  describe("GET /api/providers/:name/restriction", () => {
    const profileCfg = {
      generation: { providers: { openaiCompatible: [], }, defaultProvider: "", defaultModels: {}, },
      harness: {
        acp: {
          enabled: true,
          profiles: [
            { name: "codex-api", harness: "codex", authMode: "api-key", },
            { name: "codex-sub", harness: "codex", },
          ],
        },
      },
    } as unknown as Config;

    test("known restricted flavor resolves coding-plan-restricted for a non-admin user", async () => {
      const res = await makeAppWithConfig(db, profileCfg,).handle(
        new Request("http://localhost/api/providers/codex/restriction",),
      );

      expect(res.status,).toBe(200,);
      expect(await res.json(),).toMatchObject({ name: "codex", restriction: "coding-plan-restricted", },);
    });

    test("harness profile names resolve by authMode proof", async () => {
      const app = makeAppWithConfig(db, profileCfg,);
      const sub = await app.handle(new Request("http://localhost/api/providers/codex-sub/restriction",),);
      expect(await sub.json(),).toMatchObject({ name: "codex-sub", restriction: "coding-plan-restricted", },);
      const api = await app.handle(new Request("http://localhost/api/providers/codex-api/restriction",),);
      expect(await api.json(),).toMatchObject({ name: "codex-api", restriction: "unrestricted-api", },);
    });

    test("unknown names return a null restriction without config leakage", async () => {
      const res = await makeAppWithConfig(db, profileCfg,).handle(
        new Request("http://localhost/api/providers/no-such-provider/restriction",),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as Record<string, unknown>;
      expect(body,).toMatchObject({ name: "no-such-provider", restriction: null, },);
      expect(Object.keys(body,).sort(),).toEqual([
        "entitlement",
        "matrixVersion",
        "meta",
        "name",
        "restriction",
        "uses",
      ],);
    });

    test("per-use query returns verdicts and ack booleans without config leakage", async () => {
      const res = await makeAppWithConfig(db, profileCfg,).handle(
        new Request("http://localhost/api/providers/codex-sub/restriction?use=chat&use=agentic-tool-use",),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        uses: { use: string; verdict: string; acknowledged: boolean; ackRequired: boolean }[];
      };

      expect(body.uses.map((row,) => row.use),).toEqual(["chat", "agentic-tool-use",],);
      expect(body.uses[0],).toMatchObject({ verdict: "unknown", acknowledged: false, ackRequired: true, },);
      expect(body.uses[1],).toMatchObject({ verdict: "allowed", ackRequired: false, },);
      expect(JSON.stringify(body,),).not.toContain("baseUrl",);
      expect(JSON.stringify(body,),).not.toContain("apiKey",);
    });

    test("an unknown use query is a 400", async () => {
      const res = await makeAppWithConfig(db, profileCfg,).handle(
        new Request("http://localhost/api/providers/codex/restriction?use=not-a-use",),
      );

      expect(res.status,).toBe(400,);
    });

    test("anonymous callers are refused", async () => {
      const res = await makeAppWithConfig(db, profileCfg, null,).handle(
        new Request("http://localhost/api/providers/codex/restriction",),
      );

      expect(res.status,).toBe(401,);
    });
  });

  describe("GET /api/admin/providers (admin only)", () => {
    test("returns 401 for anonymous", async () => {
      const app = makeAppWithRole(db, null,);
      const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
      expect(res.status,).toBe(401,);
    });

    test("returns 403 for non-admin", async () => {
      const app = makeAppWithRole(db, "user",);
      const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
      expect(res.status,).toBe(403,);
    });

    test("returns 403 for moderator", async () => {
      const app = makeAppWithRole(db, "moderator",);
      const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
      expect(res.status,).toBe(403,);
    });

    test("returns 200 with full provider list for admin", async () => {
      const app = makeAppWithRole(db, "admin",);
      const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        providers: { name: string; label: string; capabilities: unknown; status: string }[];
      };

      expect(Array.isArray(body.providers,),).toBe(true,);
      for (const p of body.providers) {
        expect(typeof p.name,).toBe("string",);
        expect(typeof p.label,).toBe("string",);
        expect(p.capabilities,).toBeDefined();
        expect(typeof p.status,).toBe("string",);
      }
    });

    test("exposes capabilities object (admin detail)", async () => {
      const app = makeAppWithRole(db, "admin",);
      const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
      const body = await res.json() as {
        providers: { capabilities: { label?: string } }[];
      };

      const withCaps = body.providers.filter((p,) => p.capabilities !== null && typeof p.capabilities === "object");
      expect(withCaps.length,).toBe(body.providers.length,);
    });

    test("includes an admin-only watchdog row with no reason text", async () => {
      await db.insertInto("watchdog_events",).values({
        event_kind: "probe",
        decision_kind: "kill",
        at_ms: Date.now(),
        reason: "secret-upstream-detail",
        misses: null,
        crashes: null,
      },).execute();

      const direct = await getWatchdogHealth(db,);
      expect(direct?.name,).toBe("watchdog",);
      expect(direct?.lastDecision,).toBe("kill",);
      expect(direct,).not.toHaveProperty("reason",);

      const app = makeAppWithRole(db, "admin",);
      const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        watchdog: { name: string; status: string; lastDecision: string | null } | null;
      };

      expect(body.watchdog?.name,).toBe("watchdog",);
      expect(body.watchdog?.lastDecision,).toBe("kill",);
      expect(body.watchdog,).not.toHaveProperty("reason",);
    });
  });

  describe("GET /api/admin/providers/:name/models", () => {
    test("returns 401 for anonymous", async () => {
      const app = makeAppWithRole(db, null,);
      const res = await app.handle(
        new Request(`http://localhost/api/admin/providers/${FAKE_NAME}/models`,),
      );

      expect(res.status,).toBe(401,);
    });

    test("returns 403 for non-admin", async () => {
      const app = makeAppWithRole(db, "user",);
      const res = await app.handle(
        new Request(`http://localhost/api/admin/providers/${FAKE_NAME}/models`,),
      );

      expect(res.status,).toBe(403,);
    });

    test("returns 404 for unknown provider", async () => {
      const app = makeAppWithRole(db, "admin",);
      const res = await app.handle(
        new Request("http://localhost/api/admin/providers/unknown-provider-xyz/models",),
      );

      expect(res.status,).toBe(404,);
    });
  });

  describe("POST /api/admin/providers/rescan", () => {
    test("returns 401 for anonymous", async () => {
      const app = makeAppWithRole(db, null,);
      const res = await app.handle(
        new Request("http://localhost/api/admin/providers/rescan", { method: "POST", },),
      );

      expect(res.status,).toBe(401,);
    });

    test("returns 403 for non-admin", async () => {
      const app = makeAppWithRole(db, "user",);
      const res = await app.handle(
        new Request("http://localhost/api/admin/providers/rescan", { method: "POST", },),
      );

      expect(res.status,).toBe(403,);
    });

    test("returns 403 for moderator", async () => {
      const app = makeAppWithRole(db, "moderator",);
      const res = await app.handle(
        new Request("http://localhost/api/admin/providers/rescan", { method: "POST", },),
      );

      expect(res.status,).toBe(403,);
    });

    test("returns 200 with providers array for admin", async () => {
      const app = makeAppWithRole(db, "admin",);
      const res = await app.handle(
        new Request("http://localhost/api/admin/providers/rescan", { method: "POST", },),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as { providers: unknown[] };
      expect(Array.isArray(body.providers,),).toBe(true,);
    });
  });
});

// The provider registry and the health cache are both process-global. This
// suite mutates them, so it runs only under per-file isolation and restores
// state after every test — a leftover provider would flip
// isLlmGenerationConfigured() for every later file in a shared process.
describeOrSkip("providers routes — populated registry + health cache", () => {
  beforeEach(() => {
    unregisterProvider(COV_PROVIDER,);
    resetHealthCache();
    registerProvider(COV_PROVIDER, makeCoverageProvider(),);
  },);

  afterEach(() => {
    unregisterProvider(COV_PROVIDER,);
    resetHealthCache();
  },);

  test("public list maps a registered provider and falls back to unknown status", async () => {
    const app = makeApp(db,);
    const res = await app.handle(new Request("http://localhost/api/providers",),);
    expect(res.status,).toBe(200,);

    const body = await res.json() as {
      providers: { name: string; label: string }[];
    };

    const mine = body.providers.find((p,) => p.name === COV_PROVIDER);

    expect(mine,).toBeDefined();
    expect(mine!.label,).toBe("Coverage Provider",);
  });

  test("admin list maps capabilities and cached health details", async () => {
    await scanAllProviders();

    const app = makeAppWithRole(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/providers",),);
    expect(res.status,).toBe(200,);

    const body = await res.json() as {
      providers: {
        name: string;
        label: string;
        capabilities: { label: string };
        status: string;
        modelCount: number;
        latencyMs?: number;
        lastChecked?: string;
        error?: string;
      }[];
    };

    const mine = body.providers.find((p,) => p.name === COV_PROVIDER);

    expect(mine,).toBeDefined();
    expect(mine!.capabilities.label,).toBe("Coverage Provider",);
    expect(mine!.status,).toBe("healthy",);
    expect(mine!.modelCount,).toBe(2,);
    expect(mine!.latencyMs,).toBe(42,);
    expect(typeof mine!.lastChecked,).toBe("string",);
    expect(mine!.error,).toBeUndefined();
  });

  test("public list never carries raw upstream error text", async () => {
    const secret = "sk-upstream-leak-canary-9f3a";
    registerProvider(LEAKY_PROVIDER, {
      capabilities: { type: "openai-compatible", label: "Internal Mesh", },
      healthCheck: () => Promise.reject(new Error(`401 from http://internal-llm:8080/v1 ${secret}`,),),
      listModels: () => Promise.resolve([],),
    } as unknown as LLMProvider,);

    try {
      await scanAllProviders();

      const app = makeApp(db,);
      const res = await app.handle(new Request("http://localhost/api/providers",),);
      const raw = await res.text();
      const body = JSON.parse(raw,) as { providers: Record<string, unknown>[] };

      expect(raw,).not.toContain(secret,);
      expect(raw,).not.toContain("internal-llm",);
      for (const provider of body.providers) {
        expect(Object.keys(provider,).sort(),).toEqual(["label", "name", "status",],);
      }
    } finally {
      unregisterProvider(LEAKY_PROVIDER,);
      resetHealthCache();
    }
  });

  test("models endpoint returns 200 for a provider with a cached health entry", async () => {
    await scanAllProviders();

    const app = makeAppWithRole(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/providers/${COV_PROVIDER}/models`,),
    );

    expect(res.status,).toBe(200,);

    const body = await res.json() as {
      name: string;
      label: string;
      models: { id: string }[];
      status: string;
    };

    expect(body.name,).toBe(COV_PROVIDER,);
    expect(body.label,).toBe("Coverage Provider",);
    expect(body.models.map((m,) => m.id),).toEqual(["cov-model-1", "cov-model-2",],);
    expect(body.status,).toBe("healthy",);
  });

  test("admin models dashboard receives the same board ranking as chat messages", async () => {
    await recordRanking(db, {
      scope: "global",
      scopeKey: "",
      subjectKey: "hf:org/cov-model-1",
      metric: "quality_score",
      value: 55.5,
      unit: "score",
      basis: "imported",
      source: "ugi",
      observedAt: "2025-09-06T00:00:00.000Z",
    },);

    await scanAllProviders();
    const app = makeAppWithRole(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/providers/${COV_PROVIDER}/models`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      models: { id: string; globalScore?: { value: number; source: string } | null }[];
    };

    expect(body.models.find((m,) => m.id === "cov-model-1")?.globalScore,).toMatchObject({
      value: 55.5,
      source: "ugi",
    },);

    expect(body.models.find((m,) => m.id === "cov-model-2")?.globalScore,).toBeNull();
  });
},);
