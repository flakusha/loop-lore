// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { type Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { down, up, } from "./migrations/028_user_worktree_grants";

let fixture: TestDb;
let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  sqlite = fixture.sqlite;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

function master(name: string,): { sql: string } | null {
  return sqlite.query("SELECT sql FROM sqlite_master WHERE name = ?",).get(name,) as { sql: string } | null;
}

function addUser(id: string,): void {
  sqlite.query("INSERT INTO users (id, username, display_name) VALUES (?, ?, ?)",).run(id, id, id,);
}

function addGrant(id: string, userId: string, worktreeRef: string, admin: string,): void {
  sqlite.query(
    "INSERT INTO user_worktree_grants (id, user_id, worktree_ref, granted_by) VALUES (?, ?, ?, ?)",
  ).run(id, userId, worktreeRef, admin,);
}

describe("028_user_worktree_grants", () => {
  test("down removes the table and raw index; up recreates both", async () => {
    await down(db as Kysely<unknown>,);
    expect(master("user_worktree_grants",),).toBeNull();
    expect(master("idx_user_worktree_grants_active",),).toBeNull();

    await up(db as Kysely<unknown>,);
    const sql = master("user_worktree_grants",)?.sql ?? "";
    expect(sql,).toContain('"granted_by" text not null references "users" ("id") on delete restrict',);
    const columns = sqlite.query('PRAGMA table_info("user_worktree_grants")',).all() as { name: string }[];
    expect(columns.map((col,) => col.name),).toEqual([
      "id",
      "user_id",
      "worktree_ref",
      "granted_by",
      "granted_at",
      "expires_at",
      "revoked_at",
      "revoked_by",
    ],);

    const indexSql = master("idx_user_worktree_grants_active",)?.sql.replace(/\s+/g, " ",);
    expect(indexSql,).toContain("CREATE UNIQUE INDEX idx_user_worktree_grants_active",);
    expect(indexSql,).toContain("ON user_worktree_grants (user_id) WHERE revoked_at IS NULL",);
  });

  test("one active grant per user; expiry does not free the slot, revocation does", async () => {
    addUser("u-1",);
    addUser("admin-1",);
    addGrant("g-1", "u-1", "agent-1", "admin-1",);

    expect(() => addGrant("g-2", "u-1", "agent-2", "admin-1",)).toThrow();
    sqlite.query("UPDATE user_worktree_grants SET expires_at = '2000-01-01 00:00:00' WHERE id = 'g-1'",).run();
    expect(() => addGrant("g-3", "u-1", "agent-2", "admin-1",)).toThrow();

    sqlite.query(
      "UPDATE user_worktree_grants SET revoked_at = datetime('now'), revoked_by = 'admin-1' WHERE id = 'g-1'",
    ).run();

    addGrant("g-4", "u-1", "agent-2", "admin-1",);
    const rows = sqlite.query(
      "SELECT id, expires_at, revoked_at, revoked_by FROM user_worktree_grants WHERE user_id = 'u-1' ORDER BY id",
    ).all() as { id: string; expires_at: string | null; revoked_at: string | null; revoked_by: string | null }[];

    expect(rows,).toHaveLength(2,);

    const g1 = rows.find((row,) => row.id === "g-1");
    expect(g1?.expires_at,).toBe("2000-01-01 00:00:00",);
    expect(g1?.revoked_at,).not.toBeNull();
    expect(g1?.revoked_by,).toBe("admin-1",);

    const g4 = rows.find((row,) => row.id === "g-4");
    expect(g4,).toBeDefined();
    expect(g4?.revoked_at,).toBeNull();
    expect(g4?.revoked_by,).toBeNull();
  });

  test("foreign keys cascade on subject deletion and restrict on admin deletion", async () => {
    addUser("u-1",);
    addUser("admin-1",);
    addGrant("g-1", "u-1", "agent-1", "admin-1",);

    expect(() => addGrant("g-foreign", "missing-user", "agent-2", "admin-1",)).toThrow();
    expect(() => sqlite.query("DELETE FROM users WHERE id = 'admin-1'",).run()).toThrow();
    sqlite.query("DELETE FROM users WHERE id = 'u-1'",).run();
    expect(sqlite.query("SELECT id FROM user_worktree_grants",).all(),).toEqual([],);
  });
});
