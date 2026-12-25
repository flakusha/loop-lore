// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for config-menu routes.
 *
 * Verifies:
 *   - GET 401 for anonymous
 *   - GET 200 admin sees all sections
 *   - GET 200 user sees only user-scope sections
 *   - PATCH 401 for anonymous
 *   - PATCH 403 for non-admin writing admin-scope key
 *   - PATCH 200 admin writes system_config
 *   - PATCH 200 user writes settings
 *   - PATCH 400 unknown key
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { setConfig, } from "../admin/config";
import { isSecretConfigKeyName, } from "../admin/config-keys";
import { buildConfigMenu, } from "../config/sections/menu";
import type { DB, } from "../db/schema";
import { createTestDb, type TestDb, } from "../test-utils/create-test-db";
import { configMenuRoutes, } from "./config-menu";

function makeApp(db: Kysely<DB>, userRole: string | null,) {
  const app = new Elysia({ name: "test-config-menu", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(configMenuRoutes({ database: db, },),);
}

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
},);

afterAll(() => {
  sqlite.close();
},);

describe("config-menu routes", () => {
  test("GET /api/v1/config-menu returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/v1/config-menu returns admin sections for admin", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
    expect(res.status,).toBe(200,);
    const body = await res.json();
    expect(body.role,).toBe("admin",);
    expect(body.sections.length,).toBeGreaterThan(1,);
    const authSection = body.sections.find((s: { key: string },) => s.key === "auth");
    expect(authSection,).toBeDefined();
    const regOpen = authSection.fields.find((f: { key: string },) => f.key === "registration_open");
    expect(regOpen,).toBeDefined();
    expect(regOpen.editable,).toBe(true,);
  });

  test("GET /api/v1/config-menu returns only user sections for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
    expect(res.status,).toBe(200,);
    const body = await res.json();
    expect(body.role,).toBe("user",);
    expect(body.sections.length,).toBe(1,);
    expect(body.sections[0].key,).toBe("preferences",);
    expect(body.sections[0].scope,).toBe("user",);
  });

  test("PATCH /api/v1/config-menu returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "theme", value: "dark", },),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("PATCH /api/v1/config-menu returns 400 for non-admin writing admin key", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "registration_open", value: "true", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("PATCH /api/v1/config-menu returns 400 for unknown key", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "nonexistent_key", value: "x", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("PATCH /api/v1/config-menu rejects non-editable admin field", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "server.port", value: "9999", },),
      },),
    );

    expect(res.status,).toBe(400,);
    const rows = await db.selectFrom("system_config",).select("key",).where("key", "=", "server.port",).execute();
    expect(rows.length,).toBe(0,);
  });

  test("PATCH /api/v1/config-menu admin writes system_config", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "registration_open", value: "true", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json();
    expect(body.ok,).toBe(true,);
    expect(body.key,).toBe("registration_open",);
  });

  test("PATCH /api/v1/config-menu user writes settings", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "theme", value: "dark", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json();
    expect(body.ok,).toBe(true,);
    expect(body.key,).toBe("theme",);
  });

  test("GET overlays persisted system_config values after a PATCH (no revert after reload)", async () => {
    const app = makeApp(db, "admin",);

    const patch = await app.handle(
      new Request("http://localhost/api/v1/config-menu", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ key: "registration_open", value: "false", },),
      },),
    );

    expect(patch.status,).toBe(200,);

    const get = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
    expect(get.status,).toBe(200,);
    const body = await get.json() as {
      sections: { fields: { key: string; default?: unknown }[] }[];
    };

    const field = body.sections
      .flatMap((s,) => s.fields)
      .find((f,) => f.key === "registration_open");

    expect(field,).toBeDefined();
    // Regression: GET used to serve the static catalog default only, so a
    // persisted admin preference reverted in the UI after reload.
    expect(field?.default,).toBe(false,);
  });

  test("GET masks persisted secret values while overlaying non-secrets", async () => {
    const secretKey = "tui.sessionToken";
    const secretValue = `secret-token-${crypto.randomUUID()}`;
    await setConfig(db, secretKey, secretValue,);
    await setConfig(db, "server.port", "3456",);

    const app = makeApp(db, "admin",);
    const get = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
    expect(get.status,).toBe(200,);

    const raw = await get.text();
    expect(raw,).not.toContain(secretValue,);

    const body = JSON.parse(raw,) as {
      sections: { fields: { key: string; default?: unknown }[] }[];
    };

    const fields = body.sections.flatMap((s,) => s.fields);
    const secretField = fields.find((f,) => f.key === secretKey);
    const portField = fields.find((f,) => f.key === "server.port");

    expect(secretField,).toBeDefined();
    // Masked but present: the key stays in the payload with a fixed placeholder.
    expect(secretField?.default,).toBe("***REDACTED***",);
    expect(portField,).toBeDefined();
    expect(portField?.default,).toBe(3456,);
  });

  test("GET masks every persisted secret-bearing field, whatever its type", async () => {
    // Cover the whole secret surface, not one key: a regression that masks only
    // string fields, or that drops the key-name fallback for catalog fields not
    // flagged `secret` (e.g. db.url), still passes a tui.sessionToken-only test.
    const secretFields = buildConfigMenu(true,)
      .flatMap((s,) => s.fields)
      .filter((f,) => f.secret || isSecretConfigKeyName(f.key,));

    const sentinels = new Map<string, string>();
    for (const f of secretFields) {
      const sentinel = `sentinel-${f.key}-${crypto.randomUUID()}`;
      sentinels.set(f.key, sentinel,);
      await setConfig(db, f.key, sentinel,);
    }

    const app = makeApp(db, "admin",);
    const get = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
    expect(get.status,).toBe(200,);

    const raw = await get.text();
    const body = JSON.parse(raw,) as {
      sections: { fields: { key: string; default?: unknown }[] }[];
    };

    const fields = body.sections.flatMap((s,) => s.fields);

    for (const [key, sentinel,] of sentinels) {
      expect(raw,).not.toContain(sentinel,);
      expect(fields.find((f,) => f.key === key)?.default,).toBe("***REDACTED***",);
    }
  });
});

test("tui.sessionToken is config-only: non-editable, masked, never echoed", async () => {
  const token = `sentinel-session-token-${crypto.randomUUID()}`;
  await setConfig(db, "tui.sessionToken", token,);

  const app = makeApp(db, "admin",);
  const get = await app.handle(new Request("http://localhost/api/v1/config-menu",),);
  expect(get.status,).toBe(200,);
  const raw = await get.text();
  expect(raw,).not.toContain(token,);

  const fields = (JSON.parse(raw,) as {
    sections: { fields: { key: string; secret: boolean; editable: boolean; default?: unknown }[] }[];
  }).sections.flatMap((s,) => s.fields);

  const field = fields.find((f,) => f.key === "tui.sessionToken");
  expect(field?.secret,).toBe(true,);
  expect(field?.editable,).toBe(false,);
  expect(field?.default,).toBe("***REDACTED***",);

  const patch = await app.handle(
    new Request("http://localhost/api/v1/config-menu", {
      method: "PATCH",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ key: "tui.sessionToken", value: token, },),
    },),
  );

  expect(patch.status,).toBe(400,);
});
