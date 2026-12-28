// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import { ModelRole, } from "../db/enums-core";
import type { DB, } from "../db/schema";
import { getProvider, registerProvider, unregisterProvider, } from "../generation/providers/registry";
import type { LLMProvider, } from "../generation/providers/types";
import { createLogger, getLogger, type Logger, setGlobalLogger, } from "../logger";
import { recordRanking, } from "../models/rankings";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  clearModelRoleOverride,
  getModelRoleOverrides,
  ModelRoleOverrideError,
  resolveAllModelRoles,
  resolveModelRole,
  setModelRoleOverride,
  VALID_ROLES,
} from "./model-roles";

const TEST_PROVIDER = "test-roles-provider";

/**
 * Build a stub provider for role-override tests.
 * @returns A minimal LLMProvider cast from a stub shape.
 */
function makeProvider(): LLMProvider {
  // NOTE: label is required — the provider registry is process-global, so
  // this stub is visible to other test files in the same bun process
  // (e.g. routes/admin/providers.test.ts shape-checks capabilities.label).
  return {
    capabilities: { label: "Test Roles Provider", streaming: false, },
    complete: async () => {
      throw new Error("unused",);
    },
    healthCheck: async () => ({ status: "ok" as const, }),
    listModels: async () => [],
  } as unknown as LLMProvider;
}

/**
 * Build a minimal Config with a generation section for testing.
 * @param generation - Partial generation section merged over the defaults.
 * @returns A Config cast from the minimal shape.
 */
function makeConfig(generation: Record<string, unknown> = {},): Config {
  return {
    generation: {
      defaultProvider: TEST_PROVIDER,
      defaultModels: { [TEST_PROVIDER]: "test-default-model", },
      ...generation,
    },
  } as unknown as Config;
}

// Bun's mock.module is process-global and cannot be unmocked: without
// --isolate, an earlier file (e.g. admin/provider-health-isolated.test.ts)
// may have replaced the provider registry with fakes whose register/get
// are disconnected. Sentinel roundtrip: register + read back; skip when
// the registry is a stub instead of asserting against it
// (pristine-module guard; see generation/providers/registry.test.ts).
const REGISTRY_PROBE_PROVIDER = "__registry_pristine_probe__";
const registryPristine = (() => {
  try {
    // Registry stubs export only listProviders/getProvider — a missing
    // register/unregister means stubbed.
    if (typeof registerProvider !== "function" || typeof unregisterProvider !== "function") { return false; }
    registerProvider(REGISTRY_PROBE_PROVIDER, makeProvider(),);
    const hit = getProvider(REGISTRY_PROBE_PROVIDER,) !== undefined;
    unregisterProvider(REGISTRY_PROBE_PROVIDER,);
    return hit;
  } catch {
    return false;
  }
})();

const describeReal = registryPristine ? describe : describe.skip;

describeReal("model-roles", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeEach(async () => {
    createLogger({ level: "warn", },);
    const testDb = await createTestDb();
    db = testDb.db;
    sqlite = testDb.sqlite;
    registerProvider(TEST_PROVIDER, makeProvider(),);
  },);

  afterEach(() => {
    // The provider registry is process-global: a leftover registration flips
    // isLlmGenerationConfigured() to true for every later suite (e.g.
    // routes/messages/reply.test.ts takes the LLM path and returns replied:false).
    unregisterProvider(TEST_PROVIDER,);
    sqlite.close();
  },);

  describe("resolveModelRole", () => {
    test("DB override wins over config and server defaults", async () => {
      await setModelRoleOverride(ModelRole.Main, TEST_PROVIDER, "db-model", db,);
      const config = makeConfig({
        modelRoles: { [ModelRole.Main]: { provider: "cfg-provider", model: "cfg-model", }, },
      },);

      const resolved = await resolveModelRole(ModelRole.Main, config, db,);
      expect(resolved.source,).toBe("db",);
      expect(resolved.provider,).toBe(TEST_PROVIDER,);
      expect(resolved.model,).toBe("db-model",);
    });

    test("falls back to config modelRoles when no DB override exists", async () => {
      const config = makeConfig({
        modelRoles: { [ModelRole.Captioning]: { provider: "cfg-provider", model: "cfg-model", }, },
      },);

      const resolved = await resolveModelRole(ModelRole.Captioning, config, db,);
      expect(resolved.source,).toBe("config",);
      expect(resolved.provider,).toBe("cfg-provider",);
      expect(resolved.model,).toBe("cfg-model",);
    });

    test("falls back to server defaults when neither DB nor config specifies the role", async () => {
      const resolved = await resolveModelRole(ModelRole.Main, makeConfig(), db,);
      expect(resolved.source,).toBe("default",);
      expect(resolved.provider,).toBe(TEST_PROVIDER,);
      expect(resolved.model,).toBe("test-default-model",);
    });

    test("degrades gracefully to an empty role when config.generation is missing", async () => {
      const resolved = await resolveModelRole(
        ModelRole.Main,
        {} as unknown as Config,
        db,
      );

      expect(resolved.source,).toBe("default",);
      expect(resolved.provider,).toBe("",);
      expect(resolved.model,).toBe("",);
    });

    test("falls back to config without throwing when system_config and logger are unavailable", async () => {
      // Strict-review falsifying probe: a DB missing system_config used to throw
      // from the two getConfigValue reads, breaking the file-header no-throw
      // contract. PF-9 also removed the root logger, so the warn guard is covered.
      const unavailableDb = {
        selectFrom: (table: string,) => {
          if (table === "system_config") { throw new Error("no such table: system_config",); }
          return db.selectFrom(table as keyof DB,);
        },
      } as unknown as Kysely<DB>;

      const config = makeConfig({
        modelRoles: { [ModelRole.Main]: { provider: "cfg-provider", model: "cfg-model", }, },
      },);

      const previousLogger = getLogger();
      setGlobalLogger(null as unknown as ReturnType<typeof getLogger>,);
      try {
        const resolved = await resolveModelRole(ModelRole.Main, config, unavailableDb,);
        expect(resolved.source,).toBe("config",);
        expect(resolved.provider,).toBe("cfg-provider",);
        expect(resolved.model,).toBe("cfg-model",);
      } finally {
        setGlobalLogger(previousLogger,);
      }
    });

    test("throws for a role outside VALID_ROLES", async () => {
      await expect(resolveModelRole(ModelRole.Moderation, makeConfig(), db,),).rejects.toThrow();
    });

    test("resolves the classifier role from config", async () => {
      const config = makeConfig({
        modelRoles: { [ModelRole.Classifier]: { provider: "cfg-provider", model: "cfg-model", }, },
      },);

      const resolved = await resolveModelRole(ModelRole.Classifier, config, db,);
      expect(resolved.source,).toBe("config",);
      expect(resolved.provider,).toBe("cfg-provider",);
      expect(resolved.model,).toBe("cfg-model",);
    });

    test("scenario ranking selects a default model; an explicit config still bypasses it", async () => {
      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "hf:org/ranked-model",
        metric: "quality_score",
        value: 0.9,
        basis: "imported",
        source: "livebench",
        observedAt: "2026-11-01T00:00:00.000Z",
      },);

      const config = makeConfig({
        defaultModels: { [TEST_PROVIDER]: "ranked-model", },
      },);

      const ranked = await resolveModelRole(ModelRole.Main, config, db, { scenario: "general", },);
      expect(ranked.source,).toBe("ranking",);
      expect(ranked.model,).toBe("ranked-model",);

      const bypassed = await resolveModelRole(
        ModelRole.Main,
        makeConfig({
          defaultModels: { [TEST_PROVIDER]: "ranked-model", },
          modelRoles: { [ModelRole.Main]: { provider: "cfg-provider", model: "cfg-model", }, },
        },),
        db,
        { scenario: "general", },
      );

      expect(bypassed.source,).toBe("config",);
      expect(bypassed.model,).toBe("cfg-model",);

      const configured = await resolveModelRole(
        ModelRole.Main,
        makeConfig({
          defaultModels: { [TEST_PROVIDER]: "ranked-model", },
          autorouteScenario: "general",
        },),
        db,
      );

      expect(configured.source,).toBe("ranking",);
      expect(configured.model,).toBe("ranked-model",);

      await setModelRoleOverride(ModelRole.Main, TEST_PROVIDER, "db-model", db,);

      const dbWins = await resolveModelRole(
        ModelRole.Main,
        makeConfig({
          defaultModels: { [TEST_PROVIDER]: "ranked-model", },
          autorouteScenario: "general",
        },),
        db,
      );

      expect(dbWins.source,).toBe("db",);
      expect(dbWins.model,).toBe("db-model",);
    });

    test("scenario ranking keeps the provider when two providers share a model id", async () => {
      const providerB = "test-roles-provider-b";
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "local",
        subjectKey: providerB + "|shared-model",
        metric: "reaction_rate",
        value: 0.8,
        basis: "measured",
        source: "loop-lore",
        // Fresh relative date: measured rows older than the 30d routing
        // window are inadmissible, so a fixed calendar date would time-bomb.
        observedAt: new Date(Date.now() - 60_000,).toISOString(),
        meta: { published: true, std_error: 0.02, messages: 40, reacted_messages: 8, },
      },);

      const config = makeConfig({
        defaultModels: { [TEST_PROVIDER]: "shared-model", [providerB]: "shared-model", },
        autorouteScenario: "observed",
      },);

      const ranked = await resolveModelRole(ModelRole.Main, config, db,);
      expect(ranked.source,).toBe("ranking",);
      expect(ranked.provider,).toBe(providerB,);
      expect(ranked.model,).toBe("shared-model",);
    });

    test("an unidentifiable shared model id degrades to the server default", async () => {
      const providerB = "test-roles-provider-b";
      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "hf:org/shared-model",
        metric: "quality_score",
        value: 0.9,
        basis: "imported",
        source: "livebench",
        observedAt: "2026-11-01T00:00:00.000Z",
      },);

      const config = makeConfig({
        defaultModels: { [TEST_PROVIDER]: "shared-model", [providerB]: "shared-model", },
        autorouteScenario: "general",
      },);

      const ranked = await resolveModelRole(ModelRole.Main, config, db,);
      expect(ranked.source,).toBe("default",);
      expect(ranked.provider,).toBe(TEST_PROVIDER,);
    });

    test("logs the chosen source when ranking selects a model", async () => {
      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "hf:org/logged-model",
        metric: "quality_score",
        value: 0.9,
        basis: "imported",
        source: "livebench",
        observedAt: "2026-11-01T00:00:00.000Z",
      },);

      const config = makeConfig({
        defaultModels: { [TEST_PROVIDER]: "logged-model", },
        autorouteScenario: "general",
      },);

      const debugs: Record<string, unknown>[] = [];
      const recorder: Logger = {
        trace: () => {},
        debug: (message: string | Record<string, unknown>, meta?: Record<string, unknown>,) => {
          if (message === "Model role resolved" && meta) { debugs.push(meta,); }
        },
        info: () => {},
        warn: () => {},
        error: () => {},
        fatal: () => {},
        child: () => recorder,
        addTransport: () => {},
        setBindings: () => {},
        setLevel: () => {},
        flush: async () => {},
      };

      const prior = getLogger();
      setGlobalLogger(recorder,);
      try {
        const ranked = await resolveModelRole(ModelRole.Main, config, db,);
        expect(ranked.source,).toBe("ranking",);
      } finally {
        setGlobalLogger(prior,);
      }

      expect(debugs.some((meta,) => meta.source === "ranking" && meta.model === "logged-model"),).toBe(true,);
    });
  });

  describe("resolveAllModelRoles", () => {
    test("returns every VALID_ROLES entry", async () => {
      const roles = await resolveAllModelRoles(makeConfig(), db,);
      expect(roles.length,).toBe(VALID_ROLES.length,);
      expect(roles.map((r,) => r.role).sort(),).toEqual([...VALID_ROLES,].sort(),);
    });
  });

  describe("model role override CRUD", () => {
    test("set/clear/get roundtrip with tuning", async () => {
      expect(await getModelRoleOverrides(db,),).toEqual({},);

      await setModelRoleOverride(ModelRole.Auxiliary, TEST_PROVIDER, "aux-model", db, {
        temperature: 0.5,
        maxTokens: 100,
      },);

      const overrides = await getModelRoleOverrides(db,);
      expect(overrides[ModelRole.Auxiliary],).toEqual({
        provider: TEST_PROVIDER,
        model: "aux-model",
        temperature: 0.5,
        maxTokens: 100,
      },);

      const resolved = await resolveModelRole(ModelRole.Auxiliary, makeConfig(), db,);
      expect(resolved.source,).toBe("db",);
      expect(resolved.model,).toBe("aux-model",);

      await clearModelRoleOverride(ModelRole.Auxiliary, db,);
      expect(await getModelRoleOverrides(db,),).toEqual({},);

      const afterClear = await resolveModelRole(ModelRole.Auxiliary, makeConfig(), db,);
      expect(afterClear.source,).toBe("default",);
    });

    test("ignores roles outside VALID_ROLES", async () => {
      await db.insertInto("model_role_overrides",)
        .values({ role: "not-a-valid-role", provider: TEST_PROVIDER, model: "stray", } as never,)
        .execute();

      expect(await getModelRoleOverrides(db,),).toEqual({},);
    });

    test("set throws on unknown provider", async () => {
      await expect(
        setModelRoleOverride(ModelRole.Main, "no-such-provider", "m", db,),
      ).rejects.toThrow(/not found/,);
    });

    test("clear throws on invalid role", async () => {
      await expect(clearModelRoleOverride(ModelRole.Moderation, db,),).rejects.toThrow();
    });

    test("rejects an invalid role with ModelRoleOverrideError", async () => {
      let caught: unknown;
      try {
        await setModelRoleOverride(ModelRole.Moderation, TEST_PROVIDER, "m", db,);
      } catch (error) {
        caught = error;
      }

      expect(caught,).toBeInstanceOf(ModelRoleOverrideError,);
      const err = caught as ModelRoleOverrideError;
      expect(err.name,).toBe("ModelRoleOverrideError",);
      expect(err.message,).toBe('Invalid model role: "moderation"',);
    });

    test("rejects an unknown provider with ModelRoleOverrideError", async () => {
      let caught: unknown;
      try {
        await setModelRoleOverride(ModelRole.Main, "no-such-provider", "m", db,);
      } catch (error) {
        caught = error;
      }

      expect(caught,).toBeInstanceOf(ModelRoleOverrideError,);
      const err = caught as ModelRoleOverrideError;
      expect(err.name,).toBe("ModelRoleOverrideError",);
      expect(err.message,).toBe('Provider "no-such-provider" not found',);
    });
  });

  describe("ModelRoleOverrideError", () => {
    test("constructor sets name, message, and is an Error", () => {
      const err = new ModelRoleOverrideError("bad role",);
      expect(err,).toBeInstanceOf(Error,);
      expect(err,).toBeInstanceOf(ModelRoleOverrideError,);
      expect(err.name,).toBe("ModelRoleOverrideError",);
      expect(err.message,).toBe("bad role",);
    });
  });
},);
