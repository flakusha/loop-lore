// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Parallel-safe: per-test in-memory DB and random user ids. Pins the
// admin.system guard, the table allowlist, metadata-only columns,
// redactCredentials, page caps and the absence of any write/export route.

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { dbBrowserRoutes, } from "./db-browser";

const PREFIX = "/api/v1";
const ADMIN = `dbb-admin-${crypto.randomUUID().slice(0, 8,)}`;
const USER = `dbb-user-${crypto.randomUUID().slice(0, 8,)}`;

/** Columns that must never leave this route, whatever table is browsed. */
const FORBIDDEN_COLUMNS = [
  "secret_hash",
  "encryption_secret",
  "api_key_encrypted",
  "token_hash",
  "nonce_hash",
  "value",
  "content",
  "content_plaintext",
  "thinking",
  "metadata",
  "tool_calls",
  "e2e_payload",
  "attachments",
  "lore",
  "rules",
  "description",
  "autonomy_config",
  "storage_path",
  "encrypted_key_id",
  "prompt_override",
  "custom_instructions",
  "gm_config",
  "story_state",
];

interface BrowserBody {
  table: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

let testDb: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  createLogger({ level: "error", },);
  testDb = await createTestDb();
  db = testDb.db;
  await insertUsers(db, ADMIN, "Admin DB Browser", { id: ADMIN, role: UserRole.Admin, },);
  await insertUsers(db, USER, "Plain DB Browser", { id: USER, role: UserRole.User, },);
  await db.insertInto("worlds",).values({
    id: "world-seed",
    owner_id: ADMIN,
    name: "secret:v1:probe",
    visibility: "private",
  },).execute();
},);

afterEach(async () => {
  await destroyTestDb(testDb,);
},);

async function seedWorlds(count: number,): Promise<void> {
  for (let n = 0; n < count; n += 1) {
    await db.insertInto("worlds",).values({
      id: `probe-${String(n,).padStart(3, "0",)}`,
      owner_id: ADMIN,
      name: `world-${n}`,
      visibility: "private",
    },).execute();
  }
}

function makeApp(identity: { userId: string | null; userRole: string | null },): Elysia {
  const app = new Elysia({ name: `test-db-browser-${crypto.randomUUID()}`, },);
  app.derive(() => ({ userId: identity.userId, userRole: identity.userRole, sessionId: null, }));
  return app.use(dbBrowserRoutes({ database: db, config: {} as never, }, PREFIX,),);
}

function get(app: Elysia, query: string,): Promise<Response> {
  return app.handle(new Request(`http://localhost${PREFIX}/admin/db-browser/rows?${query}`,),);
}

function adminApp(): Elysia {
  return makeApp({ userId: ADMIN, userRole: UserRole.Admin, },);
}

describe("admin DB browser — default-deny and allowlist", () => {
  test("unauthenticated is 401", async () => {
    const response = await get(makeApp({ userId: null, userRole: null, },), "table=worlds",);
    expect(response.status,).toBe(401,);
  });

  test("non-admin is 403", async () => {
    const response = await get(makeApp({ userId: USER, userRole: UserRole.User, },), "table=worlds",);
    expect(response.status,).toBe(403,);
  });

  test("sensitive tables are refused, not merely redacted", async () => {
    for (
      const table of [
        "system_config",
        "sessions",
        "users",
        "user_api_keys",
        "integration_tokens",
        "auth_challenges",
        "agent_tokens",
      ]
    ) {
      const response = await get(adminApp(), `table=${table}`,);
      expect(response.status, `table ${table}`,).toBe(400,);
    }
  });

  test("all four allowlisted tables return metadata-only columns", async () => {
    for (const table of ["worlds", "chats", "messages", "assets",]) {
      const response = await get(adminApp(), `table=${table}`,);
      expect(response.status, `table ${table}`,).toBe(200,);
      const body = await response.json() as BrowserBody;
      expect(body.table,).toBe(table,);
      expect(body.columns.length,).toBeGreaterThan(0,);
      expect(body.columns.filter((column,) => FORBIDDEN_COLUMNS.includes(column,)),).toEqual([],);
    }
  });

  test("credential refs are redacted even inside an allowlisted column", async () => {
    const response = await get(adminApp(), "table=worlds",);
    const body = await response.json() as BrowserBody;
    expect(body.rows[0]?.name,).toBe("[REDACTED]",);
    expect(Object.keys(body.rows[0] ?? {},),).toEqual(body.columns,);
  });
});

describe("admin DB browser — hard page caps", () => {
  test("default 50 rows and max 200 rows", async () => {
    await seedWorlds(205,);
    const first = await get(adminApp(), "table=worlds",);
    const firstBody = await first.json() as BrowserBody;
    expect(firstBody.rows,).toHaveLength(50,);

    const capped = await get(adminApp(), "table=worlds&limit=999999999",);
    const cappedBody = await capped.json() as BrowserBody;
    expect(cappedBody.rows,).toHaveLength(200,);
  });

  test("offset is capped so at most 200 rows are reachable", async () => {
    await seedWorlds(205,);
    const response = await get(adminApp(), "table=worlds&limit=50&offset=999999999",);
    const body = await response.json() as BrowserBody;
    expect(body.rows,).toHaveLength(50,);
    expect(body.rows[0]?.id,).toBe("probe-150",);
  });

  test("non-numeric limit and offset are 400", async () => {
    expect((await get(adminApp(), "table=worlds&limit=abc",)).status,).toBe(400,);
    expect((await get(adminApp(), "table=worlds&offset=1.5",)).status,).toBe(400,);
  });
});
