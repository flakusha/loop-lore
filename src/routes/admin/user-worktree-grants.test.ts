// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/admin/user-worktree-grants.test.ts — admin REST over the real
// Elysia plugin and fixture DB. Parallel-safe: per-test in-memory DB, unique
// ids, no process.env mutation. The non-admin matrix asserts the grant store
// is untouched (no service writes behind the guard).

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { userWorktreeGrantRoutes, } from "./user-worktree-grants";

const PREFIX = "/api/v1";
const ADMIN = `uwg-admin-${crypto.randomUUID().slice(0, 8,)}`;
const USER = `uwg-user-${crypto.randomUUID().slice(0, 8,)}`;
const TARGET = `uwg-target-${crypto.randomUUID().slice(0, 8,)}`;
const REF = `wt-${crypto.randomUUID().slice(0, 8,)}`;

let testDb: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await insertUsers(db, ADMIN, "Grant Admin", { id: ADMIN, role: UserRole.Admin, },);
  await insertUsers(db, USER, "Plain User", { id: USER, role: UserRole.User, },);
  await insertUsers(db, TARGET, "Grant Target", { id: TARGET, role: UserRole.User, },);
},);

afterEach(async () => {
  await destroyTestDb(testDb,);
},);

function makeApp(identity: { userId: string | null; userRole: string | null },): Elysia {
  const app = new Elysia({ name: `test-user-worktree-grants-${crypto.randomUUID()}`, },);
  app.derive(() => ({ userId: identity.userId, userRole: identity.userRole, sessionId: null, }));
  return app.use(userWorktreeGrantRoutes({ database: db, config: {} as never, }, PREFIX,),);
}

function handle(app: Elysia, method: string, path: string, body?: unknown,): Promise<Response> {
  return app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json", },
      body: body === undefined ? undefined : JSON.stringify(body,),
    },),
  );
}

function grantPath(ref = REF,): string {
  return `${PREFIX}/admin/user-worktree-grants/${TARGET}/${ref}`;
}

async function grantRows(): Promise<readonly { granted_by: string; revoked_by: string | null }[]> {
  return await db
    .selectFrom("user_worktree_grants",)
    .select(["granted_by", "revoked_by",],)
    .execute();
}

describe("user-worktree-grant admin routes — default-deny", () => {
  test("non-admin POST/DELETE/GET are 403 with no service writes", async () => {
    const app = makeApp({ userId: USER, userRole: UserRole.User, },);
    expect(
      (await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
        userId: TARGET,
        worktreeRef: REF,
      },)).status,
    ).toBe(403,);

    expect((await handle(app, "DELETE", grantPath(),)).status,).toBe(403,);
    expect((await handle(app, "GET", `${PREFIX}/admin/user-worktree-grants/${TARGET}`,)).status,)
      .toBe(403,);

    expect(await grantRows(),).toEqual([],);
  });

  test("unauthenticated POST/DELETE/GET are 401 with no service writes", async () => {
    const app = makeApp({ userId: null, userRole: null, },);
    expect(
      (await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
        userId: TARGET,
        worktreeRef: REF,
      },)).status,
    ).toBe(401,);

    expect((await handle(app, "DELETE", grantPath(),)).status,).toBe(401,);
    expect((await handle(app, "GET", `${PREFIX}/admin/user-worktree-grants/${TARGET}`,)).status,)
      .toBe(401,);

    expect(await grantRows(),).toEqual([],);
  });
});

describe("user-worktree-grant admin routes — lifecycle", () => {
  test("POST/GET/DELETE use the authenticated admin as issuer and revoker", async () => {
    const app = makeApp({ userId: ADMIN, userRole: UserRole.Admin, },);

    const post = await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
      userId: TARGET,
      worktreeRef: REF,
    },);

    expect(post.status,).toBe(200,);
    const { data: { grant, }, } = await post.json() as {
      data: { grant: { id: string; userId: string; grantedBy: string; revokedBy: string | null } };
    };

    expect(grant.userId,).toBe(TARGET,);
    expect(grant.grantedBy,).toBe(ADMIN,);
    expect(grant.revokedBy,).toBeNull();

    const row = await db
      .selectFrom("user_worktree_grants",)
      .selectAll()
      .where("id", "=", grant.id,)
      .executeTakeFirst();

    expect(row?.user_id,).toBe(TARGET,);
    expect(row?.granted_by,).toBe(ADMIN,);
    expect(row?.revoked_at,).toBeNull();

    const list = await handle(app, "GET", `${PREFIX}/admin/user-worktree-grants/${TARGET}`,);
    expect(list.status,).toBe(200,);
    const { data: { grants, }, } = await list.json() as { data: { grants: readonly { id: string }[] } };
    expect(grants.map((entry,) => entry.id),).toEqual([grant.id,],);

    const del = await handle(app, "DELETE", grantPath(),);
    expect(del.status,).toBe(200,);
    const { data: { grant: revoked, }, } = await del.json() as { data: { grant: { revokedBy: string } } };
    expect(revoked.revokedBy,).toBe(ADMIN,);
    const after = await db
      .selectFrom("user_worktree_grants",)
      .select(["revoked_at", "revoked_by",],)
      .where("id", "=", grant.id,)
      .executeTakeFirst();

    expect(after?.revoked_at,).toBeTruthy();
    expect(after?.revoked_by,).toBe(ADMIN,);
  });

  test("service errors map to typed 400/409 and unknown ids are not pre-validated", async () => {
    const app = makeApp({ userId: ADMIN, userRole: UserRole.Admin, },);
    const first = await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
      userId: TARGET,
      worktreeRef: REF,
    },);

    expect(first.status,).toBe(200,);

    const duplicate = await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
      userId: TARGET,
      worktreeRef: `wt-${crypto.randomUUID().slice(0, 8,)}`,
    },);

    expect(duplicate.status,).toBe(409,);

    const unknown = await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
      userId: `missing-${crypto.randomUUID().slice(0, 8,)}`,
      worktreeRef: REF,
    },);

    expect(unknown.status,).toBe(400,);
  });
});

describe("user-worktree-grant admin routes — untrusted fields", () => {
  test("a body cannot supply the principal and an absolute ref never reaches the store", async () => {
    const app = makeApp({ userId: ADMIN, userRole: UserRole.Admin, },);

    const absolute = await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
      userId: TARGET,
      worktreeRef: "/tmp/evil-worktree",
      grantedBy: USER,
      revokedBy: USER,
    },);

    expect([400, 422,],).toContain(absolute.status,);
    expect(await grantRows(),).toEqual([],);

    const principalField = await handle(app, "POST", `${PREFIX}/admin/user-worktree-grants`, {
      userId: TARGET,
      worktreeRef: REF,
      grantedBy: USER,
      revokedBy: USER,
    },);

    if (principalField.status === 200) {
      const { data: { grant, }, } = await principalField.json() as {
        data: { grant: { grantedBy: string } };
      };

      expect(grant.grantedBy,).toBe(ADMIN,);
    } else {
      expect(principalField.status,).toBe(422,);
    }

    const rows = await grantRows();
    expect(rows.some((row,) => row.granted_by === USER || row.revoked_by === USER),).toBe(false,);
  });
});
