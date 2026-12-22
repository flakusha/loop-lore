// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for plugin config routes (./config).
 *
 * Verifies:
 *   - GET redacts secret-looking keys for a plugin with no configSchema
 *     (stored values stay intact in plugin_state)
 *   - PUT rejects a body exceeding the bounded schema (422)
 *   - PUT keeps the stored secret when the client resubmits the display
 *     redaction marker
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { REDACTED_MARKER, } from "../../integrations/secrets";
import { registry, } from "../../plugins/registry";
import type { LoadedPlugin, } from "../../plugins/types";
import { createTestDb, } from "../../test-utils/create-test-db";
import { pluginConfigRoutes, } from "./config";

const PLUGIN_NAME = "cfg-test-plugin";

function makePlugin(): LoadedPlugin {
  return {
    manifest: {
      name: PLUGIN_NAME,
      version: "1.0.0",
      description: "test plugin",
      author: "test",
      config: {},
    },
    origin: "local",
    directory: "/tmp/nonexistent",
  };
}

function makeApp(db: Kysely<DB>, userRole: string | null,) {
  const app = new Elysia({ name: "test-plugin-config", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(pluginConfigRoutes({ database: db, }, "/api",),);
}

async function storedConfig(db: Kysely<DB>,): Promise<Record<string, unknown>> {
  const row = await db
    .selectFrom("plugin_state",)
    .select("config_json",)
    .where("name", "=", PLUGIN_NAME,)
    .executeTakeFirst();

  return row?.config_json === null || row?.config_json === undefined
    ? {}
    : JSON.parse(row.config_json as string,) as Record<string, unknown>;
}

let db: Kysely<DB>;

beforeAll(async () => {
  db = (await createTestDb()).db;
  registry.register(makePlugin(),);
});

afterAll(() => {
  registry.unregister(PLUGIN_NAME,);
});

describe("plugin config routes", () => {
  test("GET redacts secret-looking keys when the plugin declares no schema", async () => {
    await db.deleteFrom("plugin_state",).execute();
    const app = makeApp(db, "admin",);
    const put = await app.handle(
      new Request(`http://localhost/api/plugins/${PLUGIN_NAME}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ apiKey: "sk-live-secret", endpoint: "https://example.com", },),
      },),
    );

    expect(put.status,).toBe(200,);

    const res = await app.handle(new Request(`http://localhost/api/plugins/${PLUGIN_NAME}/config`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { config: Record<string, unknown> };
    expect(body.config.apiKey,).toBe(REDACTED_MARKER,);
    expect(body.config.endpoint,).toBe("https://example.com",);

    // The stored override keeps the real value; only the response is redacted.
    const stored = await storedConfig(db,);
    expect(stored.apiKey,).toBe("sk-live-secret",);
  });

  test("PUT keeps the stored secret when the client resubmits the redaction marker", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/plugins/${PLUGIN_NAME}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ apiKey: REDACTED_MARKER, endpoint: "https://other.example.com", },),
      },),
    );

    expect(res.status,).toBe(200,);

    const stored = await storedConfig(db,);
    expect(stored.apiKey,).toBe("sk-live-secret",);
    expect(stored.endpoint,).toBe("https://other.example.com",);
  });

  test("PUT rejects a body exceeding the bounded schema", async () => {
    const app = makeApp(db, "admin",);
    const oversized: Record<string, string> = {};
    for (let i = 0; i < 65; i++) { oversized[`k${i}`] = "v"; }
    const res = await app.handle(
      new Request(`http://localhost/api/plugins/${PLUGIN_NAME}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(oversized,),
      },),
    );

    // Elysia validates the t.Record body schema (maxProperties 64).
    expect(res.status,).toBe(422,);
  });
});
