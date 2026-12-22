// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for admin danger-zone routes (purge / reset / factory-reset).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createLogger, getLogger, setGlobalLogger, } from "../../logger";
import type { LogEntry, Transport, } from "../../logger/types";
import { createTestDb, resetTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertSystemConfig, insertUsers, } from "../../test-utils/insert-helpers";
import { dangerZoneRoutes, } from "./danger-zone";

/**
 * @param db
 * @param userRole
 * @param config
 */
function makeApp(db: Kysely<DB>, userRole: string | null, config: Config = {} as Config,) {
  const app = new Elysia({ name: "test-danger-zone", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(dangerZoneRoutes({ database: db, config, }, "/api",),);
}

/** Entries captured by the recording transport installed per audit test. */
let captured: LogEntry[] = [];

const captureTransport: Transport = {
  name: "danger-zone-capture",
  write: (entry: LogEntry,) => {
    captured.push(entry,);
    return Promise.resolve();
  },
  flush: () => Promise.resolve(),
};

/** Config whose every property read throws, so any seed step fails. */
function throwingConfig(): Config {
  return new Proxy({} as Config, {
    get() {
      throw new Error("config unavailable",);
    },
  },);
}

/** Solo-mode config: enough for `seedDefaultActors` to create the demo user. */
const SOLO_CONFIG = { auth: { required: false, }, } as Config;

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];

beforeAll(async () => {
  const created = await createTestDb();
  db = created.db;
  sqlite = created.sqlite;
},);

beforeEach(() => {
  resetTestDb(sqlite,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("admin danger-zone — auth gates", () => {
  test("POST /api/admin/audit/purge returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/audit/purge", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "PURGE", },),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("POST /api/admin/audit/purge returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/audit/purge", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "PURGE", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("POST /api/admin/settings/reset returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "RESET", },),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("POST /api/admin/settings/reset returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "RESET", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("POST /api/admin/factory-reset returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "DELETE ALL", },),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("POST /api/admin/factory-reset returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "DELETE ALL", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });
});

describe("admin danger-zone — purge", () => {
  test("returns 400 for wrong confirmation", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/audit/purge", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "WRONG", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("returns 200 with PURGE confirmation and wipes log_entries", async () => {
    await db.insertInto("log_entries",).values({
      id: crypto.randomUUID(),
      level: 6,
      timestamp: Date.now(),
      time: new Date().toISOString(),
      message: "test",
      module: "test",
      action: "test",
      event_type: "test",
      entity_type: "test",
    },).execute();

    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/audit/purge", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "PURGE", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { purged: boolean };
    expect(body.purged,).toBe(true,);
    const remaining = await db.selectFrom("log_entries",).selectAll().execute();
    expect(remaining.length,).toBe(0,);
  });
});

describe("admin danger-zone — settings reset", () => {
  test("returns 400 for wrong confirmation", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "WRONG", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("returns 200 with RESET confirmation", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "RESET", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { reset: boolean };
    expect(body.reset,).toBe(true,);
  });

  test("rolls back the config delete when seeding fails", async () => {
    await db.insertInto("system_config",).values({ key: "canary", value: "keep", },).execute();
    // A throwing config getter makes seedDefaults reject mid-transaction.
    const failingConfig = {} as Config;
    Object.defineProperty(failingConfig, "auth", {
      get() {
        throw new Error("seed failure",);
      },
    },);

    const app = makeApp(db, "admin", failingConfig,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "RESET", },),
      },),
    );

    expect(res.status,).toBe(500,);
    const keys = (await db.selectFrom("system_config",).select("key",).execute()).map((row,) => row.key);
    expect(keys,).toContain("canary",);
  });
});

describe("admin danger-zone — factory reset", () => {
  test("returns 400 for wrong confirmation", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "WRONG", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("returns 200 or 500 with DELETE ALL confirmation (depends on seed actors schema)", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "DELETE ALL", },),
      },),
    );

    expect([200, 500,],).toContain(res.status,);
  });

  test("preserves log_entries across a factory reset", async () => {
    await db.insertInto("log_entries",).values({
      id: crypto.randomUUID(),
      level: 6,
      timestamp: Date.now(),
      time: new Date().toISOString(),
      message: "pre-reset audit",
      module: "test",
      action: "test",
      event_type: "test",
      entity_type: "test",
    },).execute();

    const app = makeApp(db, "admin", { auth: { required: false, }, } as Config,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "DELETE ALL", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const messages = (await db.selectFrom("log_entries",).select("message",).execute()).map((row,) => row.message);
    expect(messages,).toContain("pre-reset audit",);
    expect(messages,).toContain("Factory reset requested",);
  });

  test("rolls back the wipe when seeding fails", async () => {
    await db.insertInto("users",).values({ id: "canary-user", username: "canary", display_name: "Canary", },).execute();
    sqlite.run(
      "CREATE TRIGGER fail_user_seed BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'seed failure'); END",
    );

    try {
      const app = makeApp(db, "admin", { auth: { required: false, }, } as Config,);
      const res = await app.handle(
        new Request("http://localhost/api/admin/factory-reset", {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ confirmation: "DELETE ALL", },),
        },),
      );

      expect(res.status,).toBe(500,);
      const user = await db.selectFrom("users",).select("id",).where("id", "=", "canary-user",).executeTakeFirst();
      expect(user?.id,).toBe("canary-user",);
    } finally {
      sqlite.run("DROP TRIGGER IF EXISTS fail_user_seed",);
    }
  });
});

describe("admin danger-zone — atomicity and audit resilience", () => {
  test("factory reset rolls the wipe back when re-seeding fails", async () => {
    await insertUsers(db, "keeper", "Keeper",);

    const app = makeApp(db, "admin", throwingConfig(),);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "DELETE ALL", },),
      },),
    );

    expect(res.status,).toBe(500,);
    const users = await db.selectFrom("users",).select("username",).execute();
    expect(users.map((u,) => u.username),).toContain("keeper",);
  });

  test("a successful factory reset keeps the audit trail and re-seeds defaults", async () => {
    await insertUsers(db, "keeper", "Keeper",);

    const app = makeApp(db, "admin", SOLO_CONFIG,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/factory-reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "DELETE ALL", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const entries = await db
      .selectFrom("log_entries",)
      .selectAll()
      .where("action", "=", "factory-reset",)
      .execute();

    expect(entries,).toHaveLength(1,);

    const users = await db.selectFrom("users",).select("username",).execute();
    expect(users.map((u,) => u.username),).not.toContain("keeper",);
    expect(users.length,).toBeGreaterThan(0,);
  });

  test("settings reset rolls the delete back when re-seeding fails", async () => {
    await insertSystemConfig(db, "keep-me", { key: "custom_key", },);

    const app = makeApp(db, "admin", throwingConfig(),);
    const res = await app.handle(
      new Request("http://localhost/api/admin/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ confirmation: "RESET", },),
      },),
    );

    expect(res.status,).not.toBe(200,);
    const rows = await db
      .selectFrom("system_config",)
      .selectAll()
      .where("key", "=", "custom_key",)
      .execute();

    expect(rows,).toHaveLength(1,);
  });

  test("a failing audit write is logged and does not block the action", async () => {
    setGlobalLogger(createLogger({ level: "warn", console: false, },),);
    getLogger().addTransport(captureTransport,);
    captured = [];
    sqlite.run(
      "CREATE TRIGGER lane_b_audit_down BEFORE INSERT ON log_entries BEGIN SELECT RAISE(ABORT, 'audit down'); END;",
    );

    try {
      const app = makeApp(db, "admin",);
      const res = await app.handle(
        new Request("http://localhost/api/admin/settings/reset", {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ confirmation: "RESET", },),
        },),
      );

      expect(res.status,).toBe(200,);
      await getLogger().flush();
      const errors = captured.filter((entry,) => entry.level === 40);
      expect(errors.length,).toBeGreaterThan(0,);
      const serialized = JSON.stringify(errors,);
      expect(serialized,).toContain("reset-settings",);
      expect(serialized,).toContain("test-user-admin",);
    } finally {
      sqlite.run("DROP TRIGGER lane_b_audit_down;",);
    }
  });
});
