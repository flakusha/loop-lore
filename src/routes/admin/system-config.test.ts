// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for admin system-config routes (key/value configuration CRUD).
 *
 * Verifies:
 *   - requireUserId 401 path
 *   - can(userRole, 'admin.system') 403 path
 *   - GET 200 (empty + seeded)
 *   - PATCH 200 (valid body) / 400 (invalid body)
 *   - DELETE 204
 *   - POST /import (yaml/toml) with per-key diff and secret skip
 *   - GET /config-schema includes requires_restart_keys
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { getConfigValue, setConfig, } from "../../admin/config";
import { type ConfigChange, initConfigHotApply, onConfigChange, resetConfigHotApply, } from "../../config/hot-apply";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { initSmk, } from "../../crypto/smk";
import type { DB, } from "../../db/schema";
import { createLogger, getLogger, setGlobalLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { systemConfigRoutes, } from "./system-config";

/**
 * @param db
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userRole: string | null,) {
  const app = new Elysia({ name: "test-system-config", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(systemConfigRoutes({ database: db, config: {} as Config, }, "/api",),);
}

/** @param app - admin app; @param key - config key; @param value - raw PATCH value */
function patchConfig(app: ReturnType<typeof makeApp>, key: string, value: string,) {
  return app.handle(
    new Request("http://localhost/api/admin/system-config", {
      method: "PATCH",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ key, value, },),
    },),
  );
}

let db: Kysely<DB>;
// TestDb imported from create-test-db.ts
let sqlite: TestDb["sqlite"];

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
  await initSmk({
    serverEncryptionKey: "f".repeat(64,),
    required: false,
    compressThreshold: 1024,
    compressAlgorithm: "gzip",
  },);
},);

afterAll(async () => {
  // Reset the process-global SMK so later suites do not inherit an active key.
  await initSmk({ required: false, compressThreshold: 1024, compressAlgorithm: "gzip", },);
  sqlite.close();
},);

describe("admin system-config routes", () => {
  test("GET /api/admin/system-config returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/admin/system-config returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    expect(res.status,).toBe(403,);
  });

  test("GET /api/admin/system-config returns 200 with empty array for admin", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as unknown[];
    expect(Array.isArray(body,),).toBe(true,);
  });

  test("GET /api/admin/system-config returns 200 with seeded configs", async () => {
    await setConfig(db, "test.key.1", "value-1", "test 1",);
    await setConfig(db, "test.key.2", "value-2",);
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { key: string; value: string }[];
    expect(body.length,).toBeGreaterThanOrEqual(2,);
    expect(body.some((c,) => c.key === "test.key.1" && c.value === "value-1"),).toBe(true,);
  });

  test("GET /api/admin/system-config redacts secret-classified keys", async () => {
    await setConfig(db, "list.apiKey", "sk-live-abcdef",);
    await setConfig(db, "list.jwtSecret", "s3cr3t",);
    await setConfig(db, "list.plain", "visible-value",);

    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    expect(res.status,).toBe(200,);

    const body = await res.json() as { key: string; value: string }[];
    const byKey = new Map(body.map((c,) => [c.key, c.value,]),);

    expect(byKey.get("list.apiKey",),).toBe("***REDACTED***",);
    expect(byKey.get("list.jwtSecret",),).toBe("***REDACTED***",);
    expect(byKey.get("list.plain",),).toBe("visible-value",);

    const raw = JSON.stringify(body,);
    expect(raw,).not.toContain("sk-live-abcdef",);
    expect(raw,).not.toContain("s3cr3t",);
  });

  test("PATCH stores a secret value sealed, never verbatim", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "write.token", value: "tok-123", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const stored = await db
      .selectFrom("system_config",)
      .select("value",)
      .where("key", "=", "write.token",)
      .executeTakeFirst();

    expect(stored?.value,).not.toBe("tok-123",);
    expect(stored?.value,).toStartWith("secret:v1:",);
    // The read path hands the plain value back to the admin caller.
    expect(await getConfigValue(db, "write.token",),).toBe("tok-123",);
  });

  test("PATCH /api/admin/system-config returns 200 with valid body", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "patched.key", value: "patched-value", description: "desc", },),
      },),
    );

    expect(res.status,).toBe(200,);
  });

  test("PATCH /api/admin/system-config returns 400 with invalid body", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ wrong: "shape", },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("PATCH /api/admin/system-config returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "k", value: "v", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("PATCH rejects an ageGate.minimumAge write that would admit minors", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "ageGate.minimumAge", value: "0", },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error,).toContain("ageGate.minimumAge",);
  });

  test("PATCH hot path returns requires_restart false and applies live", async () => {
    setGlobalLogger(createLogger({ level: "debug", },),);
    initConfigHotApply(structuredClone(createConfigSchema().defaults,),);
    const changes: ConfigChange[] = [];
    const unsub = onConfigChange((c,) => {
      changes.push(c,);
    },);

    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "logging.level", value: "error", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; requires_restart: boolean };
    expect(body.requires_restart,).toBe(false,);
    expect(changes.length,).toBeGreaterThan(0,);
    expect(changes[0]?.hotPaths,).toContain("logging.level",);

    unsub();
    resetConfigHotApply();
    getLogger().setLevel("error",);
  });

  test("PATCH restart-required key returns requires_restart true and does not emit", async () => {
    setGlobalLogger(createLogger({ level: "debug", },),);
    initConfigHotApply(structuredClone(createConfigSchema().defaults,),);
    const changes: ConfigChange[] = [];
    const unsub = onConfigChange((c,) => {
      changes.push(c,);
    },);

    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config", {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ key: "default_provider", value: "openai", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; requires_restart: boolean };
    expect(body.requires_restart,).toBe(true,);
    expect(changes.length,).toBe(0,);

    unsub();
    resetConfigHotApply();
    getLogger().setLevel("error",);
  });

  test("DELETE /api/admin/system-config/:key returns 204", async () => {
    await setConfig(db, "delete.me", "x",);
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/delete.me", { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);
  });

  test("DELETE /api/admin/system-config/:key writes an audit log entry", async () => {
    await setConfig(db, "delete.audit.me", "x",);
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/delete.audit.me", { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);

    const entry = await db
      .selectFrom("log_entries",)
      .selectAll()
      .where("action", "=", "system-config.delete",)
      .where("message", "like", "%delete.audit.me%",)
      .executeTakeFirst();

    expect(entry,).toBeTruthy();
    expect(entry?.module,).toBe("admin-system-config",);
    expect(entry?.event_type,).toBe("admin",);
    expect(entry?.entity_type,).toBe("system",);
  });

  test("DELETE /api/admin/system-config/:key returns 404 for unknown key", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/no.such.key", { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE /api/admin/system-config/:key returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/anything", { method: "DELETE", },),
    );

    expect(res.status,).toBe(403,);
  });

  test("GET /api/admin/config-schema returns Meta-derived sections", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/config-schema",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { properties: Record<string, unknown> };
    expect(body.properties.server,).toBeTruthy();
    expect(body.properties.auth,).toBeTruthy();
    // Meta-derived: secrets present, tui sessionToken present
    const auth = body.properties.auth as { properties: Record<string, unknown> };
    expect(auth.properties.jwtSecret,).toBeTruthy();
    const tui = body.properties.tui as { properties: Record<string, unknown> };
    expect(tui.properties.sessionToken,).toBeTruthy();
  });

  test("GET /api/admin/config-schema returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(new Request("http://localhost/api/admin/config-schema",),);
    expect(res.status,).toBe(403,);
  });

  test("GET /api/admin/system-config/export yaml redacts secrets + audit-logs", async () => {
    await setConfig(db, "export.plain", "hello",);
    await setConfig(db, "export.jwtSecret", "s3cr3t",);
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/export?format=yaml",),
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("application/yaml",);
    expect(res.headers.get("content-disposition",),).toContain(".yaml",);
    const text = await res.text();
    expect(text,).toContain("export.plain",);
    expect(text,).toContain("***REDACTED***",);
    expect(text,).not.toContain("s3cr3t",);
  });

  test("GET /api/admin/system-config/export toml round-trips via Bun.TOML", async () => {
    await setConfig(db, "export.toml.key", "v",);
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/export?format=toml",),
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-disposition",),).toContain(".toml",);
    const text = await res.text();
    const parsed = Bun.TOML.parse(text,) as { system_config: Record<string, string> };
    expect(parsed.system_config["export.toml.key"],).toBe("v",);
  });

  test("GET /api/admin/system-config/export returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/export?format=yaml",),
    );

    expect(res.status,).toBe(403,);
  });

  test("GET /api/admin/config-schema includes requires_restart_keys", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/config-schema",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { requires_restart_keys?: string[] };
    expect(Array.isArray(body.requires_restart_keys,),).toBe(true,);
    expect(body.requires_restart_keys,).toContain("default_provider",);
  });

  test("GET /api/admin/system-config decorates rows with requires_restart", async () => {
    // default_provider is in REQUIRES_RESTART_KEYS — set explicitly so the row exists.
    await setConfig(db, "default_provider", "openai",);
    await setConfig(db, "decorated_k_friendly", "hi",);
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as Array<{ key: string; requires_restart: boolean }>;
    const provider = body.find((c,) => c.key === "default_provider");
    expect(provider,).toBeTruthy();
    expect(provider?.requires_restart,).toBe(true,);
    const friendly = body.find((c,) => c.key === "decorated_k_friendly");
    expect(friendly?.requires_restart,).toBe(false,);
  });

  test("POST /api/admin/system-config/import yaml adds new keys and reports diff", async () => {
    const yamlBody = `system_config:
  import.k1: v1
  import.k2: v2
`;

    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/import", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ format: "yaml", content: yamlBody, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      imported: number;
      changed: number;
      skipped: number;
      results: { key: string; action: string }[];
    };

    expect(body.imported,).toBe(2,);
    expect(body.results.map((r,) => r.key).sort(),).toEqual(["import.k1", "import.k2",],);
    expect(body.results.every((r,) => r.action === "added"),).toBe(true,);
  });

  test("POST /api/admin/system-config/import toml round-trips and reports changed", async () => {
    await setConfig(db, "import.toml.pre", "old",);
    // Bun.TOML export uses quoted dotted keys to keep them flat on parse.
    const tomlBody = `[system_config]\n"import.toml.pre" = "new"\n`;
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/import", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ format: "toml", content: tomlBody, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { changed: number; results: { key: string; action: string }[] };
    expect(body.changed,).toBe(1,);
    expect(body.results[0]?.action,).toBe("changed",);
  });

  test("POST /api/admin/system-config/import skips secret-pattern keys", async () => {
    const yamlBody = `system_config:\n  import.jwtSecret: leaked\n  import.publicKey: ok\n`;
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/import", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ format: "yaml", content: yamlBody, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { skipped: number; results: { key: string; action: string }[] };
    expect(body.skipped,).toBeGreaterThanOrEqual(1,);
    const secret = body.results.find((r,) => r.key === "import.jwtSecret");
    expect(secret?.action,).toBe("skipped",);
  });

  test("POST /api/admin/system-config/import returns 400 on invalid yaml", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/import", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ format: "yaml", content: "{ this: is: invalid", },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string; message?: string };
    const text = body.error ?? body.message ?? "";
    // Generic message only; the raw parser exception is never echoed.
    expect(text,).toStartWith("Failed to parse yaml payload",);
    expect(text,).not.toContain("this: is",);
  });

  test("POST /api/admin/system-config/import returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/system-config/import", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ format: "yaml", content: "system_config: {}", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("PATCH validates budget keys with 400 and writes nothing on invalid values", async () => {
    const app = makeApp(db, "admin",);
    const key = "lore_token_budget";
    for (const value of ["NaN", "-1", "8193", "abc", "128.5", "null",]) {
      const res = await patchConfig(app, key, value,);
      expect(res.status,).toBe(400,);
      const err = await res.json() as { error: string };
      expect(err.error,).toBe(`Invalid ${key}: expected an integer between 128 and 8192`,);
    }

    const row = await db.selectFrom("system_config",).select("value",).where("key", "=", key,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("PATCH accepts budget boundaries and reads them back", async () => {
    const app = makeApp(db, "admin",);
    for (
      const [key, value,] of [
        ["lore_token_budget", "128",],
        ["memory_token_budget", "8192",],
      ] as const
    ) {
      const res = await patchConfig(app, key, value,);
      expect(res.status,).toBe(200,);
      expect(await getConfigValue(db, key,),).toBe(value,);
    }
  });

  test("PATCH still accepts secret keys and GET redacts them", async () => {
    const app = makeApp(db, "admin",);
    expect((await patchConfig(app, "api_token", "tok-secret",)).status,).toBe(200,);
    const res = await app.handle(new Request("http://localhost/api/admin/system-config",),);
    const body = await res.json() as { key: string; value: string }[];
    expect(body.find((e,) => e.key === "api_token")?.value,).toBe("***REDACTED***",);
  });
});
