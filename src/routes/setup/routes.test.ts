// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the setup-state endpoint (GET /api/v1/setup/state).
 *
 * Verifies:
 *   - 401 for anonymous callers, 403 for non-admins, 200 for admins
 *   - the six stable check ids, identical across calls
 *   - the fresh-clone env/PII check names NSFW_PII_SECRET in prod mode
 *
 * Deterministic: no network, no ports, no sleeps.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { RegisterPluginsOpts, } from "../../app/register-plugins";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { baseSurface, } from "../v1/base-surface";
import { setupChecks, } from "./checks";
import { setupRoutes, } from "./routes";

/**
 * The v1 barrel as the server mounts it (admin caller). The route lives ONLY
 * in `src/routes/v1/base-surface.ts`, so mounting the barrel is what proves
 * the shipped path is wired.
 */
function barrelApp(): { handle(request: Request,): Promise<Response> } {
  const app = new Elysia({ name: "test-setup-barrel", },)
    .derive(() => ({ userId: "user-1", userRole: "admin", }))
    .use(baseSurface({ database: db, config: testConfig(), } as unknown as RegisterPluginsOpts,),);

  return app as unknown as { handle(request: Request,): Promise<Response> };
}

/** The stable, documented check ids. */
const STABLE_IDS = ["env.pii", "provider.health", "smk", "model.roles", "native", "tls",];

/** Minimal config: no generation section, no TLS paths, no PII secrets. */
function testConfig(): Config {
  return {
    server: { tls: { key: "/nonexistent/setup-state/key.pem", cert: "/nonexistent/setup-state/cert.pem", }, },
  } as unknown as Config;
}

/**
 * @param db
 * @param userRole - null for an anonymous caller.
 */
function makeApp(db: Kysely<DB> | undefined, userRole: string | null,) {
  const app = new Elysia({ name: "test-setup", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? "user-1" : null,
    userRole,
  }));

  // NO prefix argument on purpose: the factory default IS the shipped
  // contract (`/api/v1`), so this test fails if it regresses to `/api`.
  return app.use(setupRoutes({ database: db, config: testConfig(), },),);
}

let db: Kysely<DB>;
// TestDb imported from create-test-db.ts
let sqlite: TestDb["sqlite"];

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
},);

afterAll(async () => {
  sqlite.close();
},);

describe("setup state route", () => {
  test("GET /api/v1/setup/state returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/v1/setup/state returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
    expect(res.status,).toBe(403,);
  });

  test("GET /api/v1/setup/state returns 200 with the six stable check ids for admin", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { checks: Array<{ id: string; ok: boolean; hint?: string }> };
    expect(Array.isArray(body.checks,),).toBe(true,);
    // Exact ids IN ORDER — the order is part of the published contract.
    expect(body.checks.map((check,) => check.id),).toEqual(STABLE_IDS,);

    for (const check of body.checks) {
      expect(typeof check.id,).toBe("string",);
      expect(typeof check.ok,).toBe("boolean",);
    }
  });

  test("the check ids are stable across calls", async () => {
    const app = makeApp(db, "admin",);
    const first = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
    const second = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
    const firstBody = await first.json() as { checks: Array<{ id: string }> };
    const secondBody = await second.json() as { checks: Array<{ id: string }> };
    expect(firstBody.checks.map((check,) => check.id),).toEqual(secondBody.checks.map((check,) => check.id),);
  });

  test("on a fresh clone the env/PII check names NSFW_PII_SECRET", async () => {
    const savedNodeEnv = process.env["NODE_ENV"];
    const secretEnvVars = [
      "NSFW_PII_SECRET",
      "NSFW_FLAG_REPORTER_HASH_SECRET",
      "NSFW_MODERATION_HMAC_SECRET",
      "TELEMETRY_PII_SECRET",
    ];

    const savedSecrets = secretEnvVars.map((name,) => [name, process.env[name],] as const);

    process.env["NODE_ENV"] = "production";
    for (const name of secretEnvVars) { delete process.env[name]; }

    try {
      const app = makeApp(db, "admin",);
      const res = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as { checks: Array<{ id: string; ok: boolean; hint?: string }> };

      const pii = body.checks.find((check,) => check.id === "env.pii");
      expect(pii?.ok,).toBe(false,);
      expect(pii?.hint ?? "",).toContain("NSFW_PII_SECRET",);
    } finally {
      if (savedNodeEnv === undefined) {
        delete process.env["NODE_ENV"];
      } else {
        process.env["NODE_ENV"] = savedNodeEnv;
      }

      for (const [name, value,] of savedSecrets) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  test("the v1 barrel serves /api/v1/setup/state", async () => {
    const app = barrelApp();
    const res = await app.handle(new Request("http://localhost/api/v1/setup/state",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { checks: Array<{ id: string }> };
    expect(body.checks.map((check,) => check.id),).toEqual(STABLE_IDS,);
  });

  test("there is no unversioned /api/setup/state mount", async () => {
    const app = barrelApp();
    const res = await app.handle(new Request("http://localhost/api/setup/state",),);
    expect(res.status,).toBe(404,);
  });

  test("the provider-health hint names the failing provider", async () => {
    const { mock, } = await import("bun:test");
    const health = await import("../../admin/provider-health");
    const failing = [{ name: "dead-provider", status: "unhealthy", error: "connection refused", },];
    mock.module("../../admin/provider-health", () => ({ ...health, getHealthCache: () => failing, }),);
    try {
      const checks = await setupChecks(testConfig(),);
      const provider = checks.find((check,) => check.id === "provider.health");
      expect(provider?.ok,).toBe(false,);
      expect(provider?.hint,).toContain("dead-provider: connection refused",);
    } finally {
      mock.module("../../admin/provider-health", () => health,);
    }
  });

  test("a healthy provider and a resolvable main role report ok", async () => {
    const { mock, } = await import("bun:test");
    const health = await import("../../admin/provider-health");
    const okCache = [{ name: "live-provider", status: "healthy", },];
    mock.module("../../admin/provider-health", () => ({ ...health, getHealthCache: () => okCache, }),);
    try {
      const checks = await setupChecks(
        {
          server: { tls: { key: "/nonexistent/setup-state/key.pem", cert: "/nonexistent/setup-state/cert.pem", }, },
          generation: { modelRoles: { main: { provider: "live-provider", model: "m", }, }, },
        } as unknown as Config,
        {
          selectFrom: () => ({
            where: () => ({ selectAll: () => ({ executeTakeFirst: () => Promise.resolve(undefined,), }), }),
          }),
        } as unknown as Kysely<DB>,
      );

      expect(checks.find((check,) => check.id === "provider.health")?.ok,).toBe(true,);
      expect(checks.find((check,) => check.id === "model.roles")?.ok,).toBe(true,);
    } finally {
      mock.module("../../admin/provider-health", () => health,);
    }
  });

  test("an SD-only catalog fails chat readiness with a kind-specific hint", async () => {
    const { mock, } = await import("bun:test");
    const health = await import("../../admin/provider-health");
    const sdCache = [{
      name: "honkbox",
      status: "healthy",
      models: [{ id: "sd15", raw: { kind: "sd", }, }, { id: "vae", raw: { kind: "vae", }, },],
    },];

    mock.module("../../admin/provider-health", () => ({ ...health, getHealthCache: () => sdCache, }),);
    try {
      const checks = await setupChecks(
        {
          server: { tls: { key: "/nonexistent/setup-state/key.pem", cert: "/nonexistent/setup-state/cert.pem", }, },
          generation: { modelRoles: { main: { provider: "honkbox", model: "sd15", }, }, },
        } as unknown as Config,
        {
          selectFrom: () => ({
            where: () => ({ selectAll: () => ({ executeTakeFirst: () => Promise.resolve(undefined,), }), }),
          }),
        } as unknown as Kysely<DB>,
      );

      const provider = checks.find((check,) => check.id === "provider.health");
      expect(provider?.ok,).toBe(false,);
      expect(provider?.hint,).toContain("no LLM-capable entry (kind llm)",);
      const roles = checks.find((check,) => check.id === "model.roles");
      expect(roles?.ok,).toBe(false,);
      expect(roles?.hint,).toContain("no LLM-capable entry (kind llm)",);
    } finally {
      mock.module("../../admin/provider-health", () => health,);
    }
  });

  test("a mixed catalog with the role assigned to the SD model fails model.roles", async () => {
    const { mock, } = await import("bun:test");
    const health = await import("../../admin/provider-health");
    const cache = [{
      name: "honkbox",
      status: "healthy",
      models: [{ id: "sd15", raw: { kind: "sd", }, }, { id: "qwen", raw: { kind: "llm", }, },],
    },];

    mock.module("../../admin/provider-health", () => ({ ...health, getHealthCache: () => cache, }),);
    try {
      const checks = await setupChecks(
        {
          server: { tls: { key: "/nonexistent/setup-state/key.pem", cert: "/nonexistent/setup-state/cert.pem", }, },
          generation: { modelRoles: { main: { provider: "honkbox", model: "sd15", }, }, },
        } as unknown as Config,
        {
          selectFrom: () => ({
            where: () => ({ selectAll: () => ({ executeTakeFirst: () => Promise.resolve(undefined,), }), }),
          }),
        } as unknown as Kysely<DB>,
      );

      expect(checks.find((check,) => check.id === "model.roles")?.ok,).toBe(false,);
      expect(checks.find((check,) => check.id === "model.roles")?.hint,).toContain('sd15" is not LLM-capable',);
    } finally {
      mock.module("../../admin/provider-health", () => health,);
    }
  });

  test("a mixed sd+llm catalog and an llm-only catalog are chat ready", async () => {
    const { mock, } = await import("bun:test");
    const health = await import("../../admin/provider-health");
    for (
      const models of [
        [{ id: "sd15", raw: { kind: "sd", }, }, { id: "qwen", raw: { kind: "llm", }, },],
        [{ id: "qwen", raw: { kind: "llm", }, },],
      ]
    ) {
      const cache = [{ name: "honkbox", status: "healthy", models, },];
      mock.module("../../admin/provider-health", () => ({ ...health, getHealthCache: () => cache, }),);
      try {
        const checks = await setupChecks(
          {
            server: { tls: { key: "/nonexistent/setup-state/key.pem", cert: "/nonexistent/setup-state/cert.pem", }, },
            generation: { modelRoles: { main: { provider: "honkbox", model: "qwen", }, }, },
          } as unknown as Config,
          {
            selectFrom: () => ({
              where: () => ({ selectAll: () => ({ executeTakeFirst: () => Promise.resolve(undefined,), }), }),
            }),
          } as unknown as Kysely<DB>,
        );

        expect(checks.find((check,) => check.id === "provider.health")?.ok,).toBe(true,);
        expect(checks.find((check,) => check.id === "model.roles")?.ok,).toBe(true,);
      } finally {
        mock.module("../../admin/provider-health", () => health,);
      }
    }
  });
});
