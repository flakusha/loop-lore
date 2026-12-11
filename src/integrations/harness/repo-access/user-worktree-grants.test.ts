// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { type Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import {
  grantUserWorktree,
  listUserWorktreeGrants,
  resolveUserWorktreeGrant,
  revokeUserWorktree,
} from "./user-worktree-grants";

let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

async function addUser(id: string,): Promise<void> {
  await db.insertInto("users",).values({ id, username: `user-${randomUUID()}`, display_name: "Test", },).execute();
}

async function users(): Promise<{ user: string; admin: string }> {
  const user = `user-${randomUUID()}`;
  const admin = `admin-${randomUUID()}`;
  await addUser(user,);
  await addUser(admin,);
  return { user, admin, };
}

describe("user worktree grant store", () => {
  test("grant, list and revoke keep an audit row and allow re-grant", async () => {
    const { user, admin, } = await users();
    const granted = await grantUserWorktree(db, {
      userId: user,
      worktreeRef: "agent-1",
      grantedBy: admin,
      expiresAt: "2999-01-01 00:00:00",
    },);

    expect(granted.ok,).toBe(true,);
    if (!granted.ok) { return; }
    expect(granted.grant.userId,).toBe(user,);
    expect(granted.grant.worktreeRef,).toBe("agent-1",);
    expect(granted.grant.grantedBy,).toBe(admin,);
    expect(granted.grant.expiresAt,).toBe("2999-01-01 00:00:00",);
    expect(granted.grant.revokedAt,).toBeNull();
    expect((await listUserWorktreeGrants(db, user,)).grants,).toHaveLength(1,);

    const revoked = await revokeUserWorktree(db, { userId: user, worktreeRef: "agent-1", revokedBy: admin, },);
    expect(revoked.ok,).toBe(true,);
    if (!revoked.ok) { return; }
    expect(revoked.grant.revokedBy,).toBe(admin,);
    expect(revoked.grant.revokedAt,).not.toBeNull();

    expect(await grantUserWorktree(db, { userId: user, worktreeRef: "agent-2", grantedBy: admin, },),)
      .toMatchObject({ ok: true, grant: { worktreeRef: "agent-2", }, },);

    expect((await listUserWorktreeGrants(db, user,)).grants,).toHaveLength(2,);
  });

  test("refuses duplicates, invalid refs and unknown user ids", async () => {
    const { user, admin, } = await users();
    await grantUserWorktree(db, { userId: user, worktreeRef: "agent-1", grantedBy: admin, },);
    expect(await grantUserWorktree(db, { userId: user, worktreeRef: "agent-2", grantedBy: admin, },),)
      .toMatchObject({ ok: false, code: "grant_conflict", },);

    expect(await grantUserWorktree(db, { userId: user, worktreeRef: "../escape", grantedBy: admin, },),)
      .toMatchObject({ ok: false, code: "worktree_ref_invalid", },);

    expect(
      await grantUserWorktree(db, {
        userId: `missing-${randomUUID()}`,
        worktreeRef: "agent-2",
        grantedBy: admin,
      },),
    ).toMatchObject({ ok: false, code: "user_not_found", },);

    expect(
      await grantUserWorktree(db, {
        userId: user,
        worktreeRef: "agent-2",
        grantedBy: `missing-${randomUUID()}`,
      },),
    ).toMatchObject({ ok: false, code: "admin_not_found", },);
  });

  test("resolution returns only a live grant for the exact user and ref", async () => {
    const { user, admin, } = await users();
    const granted = await grantUserWorktree(db, { userId: user, worktreeRef: "agent-1", grantedBy: admin, },);
    if (!granted.ok) { throw new Error("grant failed",); }

    expect(await resolveUserWorktreeGrant({ database: db, userId: user, worktreeRef: "agent-1", },),)
      .toMatchObject({ ok: true, grant: { id: granted.grant.id, worktreeRef: "agent-1", }, },);

    expect(await resolveUserWorktreeGrant({ database: db, userId: user, worktreeRef: "agent-2", },),)
      .toMatchObject({ ok: false, code: "worktree_mismatch", },);

    expect(await resolveUserWorktreeGrant({ database: db, userId: `other-${randomUUID()}`, worktreeRef: "agent-1", },),)
      .toMatchObject({ ok: false, code: "no_active_grant", },);

    expect(await resolveUserWorktreeGrant({ database: db, userId: user, worktreeRef: "a/b", },),)
      .toMatchObject({ ok: false, code: "worktree_ref_invalid", },);

    await db.updateTable("user_worktree_grants",)
      .set({ expires_at: "2000-01-01 00:00:00", },)
      .where("id", "=", granted.grant.id,)
      .execute();

    expect(await resolveUserWorktreeGrant({ database: db, userId: user, worktreeRef: "agent-1", },),)
      .toMatchObject({ ok: false, code: "no_active_grant", },);

    await revokeUserWorktree(db, { userId: user, worktreeRef: "agent-1", revokedBy: admin, },);
    expect(await resolveUserWorktreeGrant({ database: db, userId: user, worktreeRef: "agent-1", },),)
      .toMatchObject({ ok: false, code: "no_active_grant", },);
  });

  test("revocation refuses foreign ids and does not match another ref", async () => {
    const { user, admin, } = await users();
    await grantUserWorktree(db, { userId: user, worktreeRef: "agent-1", grantedBy: admin, },);
    expect(
      await revokeUserWorktree(db, {
        userId: `missing-${randomUUID()}`,
        worktreeRef: "agent-1",
        revokedBy: admin,
      },),
    ).toMatchObject({ ok: false, code: "user_not_found", },);

    expect(
      await revokeUserWorktree(db, {
        userId: user,
        worktreeRef: "agent-1",
        revokedBy: `missing-${randomUUID()}`,
      },),
    ).toMatchObject({ ok: false, code: "admin_not_found", },);

    expect(await revokeUserWorktree(db, { userId: user, worktreeRef: "../escape", revokedBy: admin, },),)
      .toMatchObject({ ok: false, code: "worktree_ref_invalid", },);

    expect(await revokeUserWorktree(db, { userId: user, worktreeRef: "agent-2", revokedBy: admin, },),)
      .toMatchObject({ ok: false, code: "grant_conflict", },);

    expect(await revokeUserWorktree(db, { userId: user, worktreeRef: "agent-1", revokedBy: admin, },),)
      .toMatchObject({ ok: true, },);

    expect(await revokeUserWorktree(db, { userId: user, worktreeRef: "agent-1", revokedBy: admin, },),)
      .toMatchObject({ ok: false, code: "grant_conflict", },);
  });

  test("an ISO expiry earlier today is normalized and is not live", async () => {
    const { user, admin, } = await users();
    const past = new Date(Date.now() - 60_000,).toISOString();
    const granted = await grantUserWorktree(db, {
      userId: user,
      worktreeRef: "agent-1",
      grantedBy: admin,
      expiresAt: past,
    },);

    expect(granted.ok,).toBe(true,);
    if (!granted.ok) { return; }
    expect(granted.grant.expiresAt,).toBe(past.slice(0, 19,).replace("T", " ",),);

    expect(
      await resolveUserWorktreeGrant({ database: db, userId: user, worktreeRef: "agent-1", },),
    ).toMatchObject({ ok: false, code: "no_active_grant", },);
  });

  test("an unparseable expiry is refused, not stored verbatim", async () => {
    const { user, admin, } = await users();
    expect(
      await grantUserWorktree(db, {
        userId: user,
        worktreeRef: "agent-1",
        grantedBy: admin,
        expiresAt: "not-a-date",
      },),
    ).toMatchObject({ ok: false, code: "expires_at_invalid", },);

    expect((await listUserWorktreeGrants(db, user,)).grants,).toHaveLength(0,);
  });
});
