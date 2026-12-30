// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Security regression pins for the admin partials (ticket
 * TASK-add-security-regression-tests-for-critical-high-bugs): the RBAC role
 * matrix over the registered admin surface, system-config mass-assignment
 * behavior, telemetry analytics scoping, and the config-file-only logger
 * censor contract.
 *
 * Each test pins an operator-visible contract AS dev behaves today; a
 * plausible refactor that breaks one of these is a regression.
 */
import type { LogEntry, Transport, } from "@loop-lore/core/logger/types";
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createLogger, type Logger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { clearSmk, } from "../../test-utils/encryption";
import { telemetryRoutes, } from "../telemetry";
import { adminRoutes, } from "./index";

// Key-less suite: the preload tops an SMK up globally, so re-disable it here
// (this hook is registered after the preload hook and wins).
beforeEach(async () => {
  await clearSmk();
},);

/** Non-admin roles that must never pass an admin.* permission guard. */
const NON_ADMIN_ROLES = ["user", "viewer", "moderator",] as const;

/** Registered read-only admin endpoints spanning the admin surface. */
const ADMIN_GET_ENDPOINTS = [
  "/api/admin/system-config",
  "/api/admin/model-roles",
  "/api/admin/users",
  "/api/admin/stats",
  "/api/admin/cron/jobs",
  "/api/admin/blender-status",
  "/api/admin/llama-server/status",
  "/api/admin/watchdog/events",
  "/api/admin/world-events?world_id=none",
  "/api/admin/telemetry/aux",
] as const;

/** Endpoints behind the `requirePermission` middleware seam (denies with 404). */
const MIDDLEWARE_GUARD_ENDPOINTS = [
  "/api/admin/effective-config",
  "/api/admin/sd-templates",
] as const;

let db: Kysely<DB>;
let sqlite: Database;

/**
 * Mount the admin surface with a fixed auth context (the shape the global
 * auth derive injects in production).
 * @param userRole - Caller role (null = anonymous)
 * @returns The test app
 */
function adminApp(userRole: string | null,): Elysia {
  return new Elysia({ name: `sec-admin-${userRole ?? "anon"}`, },)
    .derive(() => ({ userId: userRole ? `u-${userRole}` : null, userRole, }))
    .use(adminRoutes({ database: db, config: {} as Config, },),) as unknown as Elysia;
}

/**
 * Mount the telemetry surface the same way.
 * @param userRole - Caller role
 * @returns The test app
 */
function telemetryApp(userRole: string | null,): Elysia {
  return new Elysia({ name: `sec-telemetry-${userRole ?? "anon"}`, },)
    .derive(() => ({ userId: userRole ? `u-${userRole}` : null, userRole, }))
    .use(telemetryRoutes({ database: db, },),) as unknown as Elysia;
}

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

describe("RBAC role matrix over the registered admin surface", () => {
  for (const endpoint of ADMIN_GET_ENDPOINTS) {
    test(`${endpoint} — every non-admin role gets 403`, async () => {
      for (const role of NON_ADMIN_ROLES) {
        const res = await adminApp(role,).handle(new Request(`http://localhost${endpoint}`,),);
        expect(res.status, `${endpoint} as ${role}`,).toBe(403,);
      }

      // Anonymous (no userId): the guard fails closed with 401.
      const anon = await adminApp(null,).handle(new Request(`http://localhost${endpoint}`,),);
      expect(anon.status, `${endpoint} anonymous`,).toBe(401,);
    });

    test(`${endpoint} — admin passes the guard (route registered)`, async () => {
      const res = await adminApp("admin",).handle(new Request(`http://localhost${endpoint}`,),);
      expect(res.status, `${endpoint} as admin`,).not.toBe(403,);
      expect(res.status, `${endpoint} as admin`,).not.toBe(401,);
    });
  }

  for (const endpoint of MIDDLEWARE_GUARD_ENDPOINTS) {
    test(`${endpoint} — every non-admin caller is denied (403/404)`, async () => {
      for (const role of [...NON_ADMIN_ROLES, null,]) {
        const res = await adminApp(role,).handle(new Request(`http://localhost${endpoint}`,),);
        expect([403, 404,], `${endpoint} as ${role}`,).toContain(res.status,);
      }
    });

    test(`${endpoint} — admin passes the guard (route registered)`, async () => {
      const res = await adminApp("admin",).handle(new Request(`http://localhost${endpoint}`,),);
      expect(res.status, `${endpoint} as admin`,).not.toBe(403,);
    });
  }
});

describe("system-config mass-assignment surface", () => {
  test("a non-admin cannot PATCH even a valid editable key", async () => {
    for (const role of NON_ADMIN_ROLES) {
      const res = await adminApp(role,).handle(
        new Request("http://localhost/api/admin/system-config", {
          method: "PATCH",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ key: "lore_token_budget", value: "1000", },),
        },),
      );

      expect(res.status, `PATCH as ${role}`,).toBe(403,);
    }

    const rows = await db
      .selectFrom("system_config",)
      .select("key",)
      .where("key", "=", "lore_token_budget",)
      .execute();

    expect(rows,).toHaveLength(0,);
  });

  test("secret-pattern keys are refused without encryption key material", async () => {
    const app = adminApp("admin",);
    const patch = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "test.openai_api_key", value: "sk-super-secret", },),
      },),
    );

    // Without SERVER_ENCRYPTION_KEY there is no credential envelope to seal
    // into: the write is refused outright instead of storing plaintext.
    expect(patch.status,).toBe(500,);
    expect(await patch.text(),).toContain("cannot store secret config key",);

    const rows = await db
      .selectFrom("system_config",)
      .select("key",)
      .where("key", "=", "test.openai_api_key",)
      .execute();

    expect(rows,).toHaveLength(0,);
  });
});

describe("telemetry analytics are admin-gated, not caller-id-keyed", () => {
  const ANALYTICS_GETS = [
    "/api/telemetry/analytics/summary",
    "/api/telemetry/analytics/models",
    "/api/telemetry/analytics/errors",
    "/api/telemetry/analytics/daily",
  ] as const;

  test("a non-admin cannot read analytics, no matter the query", async () => {
    for (const endpoint of ANALYTICS_GETS) {
      for (const role of NON_ADMIN_ROLES) {
        const res = await telemetryApp(role,).handle(
          new Request(`http://localhost${endpoint}?userId=other-user`,),
        );

        expect(res.status, `${endpoint} as ${role}`,).toBe(403,);
      }
    }
  });

  test("purge is admin-only too", async () => {
    const res = await telemetryApp("user",).handle(
      new Request("http://localhost/api/telemetry/analytics/purge?confirm=PURGE", { method: "DELETE", },),
    );

    expect(res.status,).toBe(403,);
  });

  test("admin passes the analytics guard (404-when-disabled, never 403)", async () => {
    const res = await telemetryApp("admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/summary",),
    );

    expect(res.status,).not.toBe(403,);
  });
});

describe("logger censor rules are config-file-only", () => {
  /**
   * Capture-transport logger for one test.
   * @param censorFields - Extra censor field globs from config
   * @returns The logger and the captured entries
   */
  function captureLogger(censorFields: string[],): { log: Logger; entries: LogEntry[] } {
    const entries: LogEntry[] = [];
    const probe: Transport = {
      name: "probe",
      async write(entry,) {
        entries.push(entry,);
      },
      async flush() {},
    };

    const log = createLogger({ level: "info", console: false, censorFields, },);
    log.addTransport(probe,);
    return { log, entries, };
  }

  test("configured censorFields redact the very next log line's meta", async () => {
    const { log, entries, } = captureLogger(["apiKey",],);
    log.info("call", { apiKey: "sk-live", plain: "visible", },);
    await log.flush();

    expect(entries,).toHaveLength(1,);
    const meta = entries[0]?.meta as Record<string, unknown>;
    expect(meta.apiKey,).toBe("[REDACTED]",);
    expect(meta.plain,).toBe("visible",);
  });

  test("default rules censor credentials even without configured fields", async () => {
    const { log, entries, } = captureLogger([],);
    log.info("call", { password: "hunter2", },);
    await log.flush();
    expect((entries[0]?.meta as Record<string, unknown>).password,).toBe("[REDACTED]",);
  });

  test("extra rules combine with, not replace, the default rules", async () => {
    const { log, entries, } = captureLogger(["apiKey",],);
    log.info("call", { apiKey: "sk-live", password: "hunter2", },);
    await log.flush();
    const meta = entries[0]?.meta as Record<string, unknown>;
    expect(meta.apiKey,).toBe("[REDACTED]",);
    expect(meta.password,).toBe("[REDACTED]",);
  });
});
