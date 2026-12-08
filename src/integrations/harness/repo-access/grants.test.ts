// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// repo-access/grants.test.ts — default grants per principal kind, the
// fail-closed intersection, and the chat_branches persistence seam.
// Parallel-safe: each DB-backed describe owns one in-memory database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { principalKind, } from "../../../middleware/principal-kind";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import {
  insertActors,
  insertChatBranches,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../../test-utils/insert-helpers";
import {
  DEFAULT_KIND_GRANTS,
  holdsCapability,
  loadChatBranchGrants,
  resolveChatBranchGrants,
  resolveRepoGrants,
  saveChatBranchGrants,
} from "./grants";

describe("DEFAULT_KIND_GRANTS — the epic defaults table", () => {
  it("internal-service holds all six capabilities", () => {
    expect([...DEFAULT_KIND_GRANTS["internal-service"],].sort(),).toEqual([
      "check:run",
      "commit:signed",
      "finalize:merge",
      "repo:write",
      "ticket:ops",
      "worktree:spawn",
    ],);
  });

  it("users and user-worktrees hold none of repo:*", () => {
    expect(DEFAULT_KIND_GRANTS.user,).toEqual([],);
    expect(DEFAULT_KIND_GRANTS["user-worktree"],).toEqual([],);
  });

  it("external agents default to worktree:spawn + check:run only", () => {
    expect([...DEFAULT_KIND_GRANTS["external-agent"],].sort(),).toEqual([
      "check:run",
      "worktree:spawn",
    ],);
  });
});

describe("resolveRepoGrants — fail-closed composition", () => {
  it("returns the kind defaults when no grant list is given", () => {
    const grants = resolveRepoGrants({ kind: principalKind("internal-service",), },);
    expect(grants.has("finalize:merge",),).toBe(true,);
    expect(grants.has("check:run",),).toBe(true,);
  });

  it("narrows an explicit list to the kind defaults' intersection", () => {
    const grants = resolveRepoGrants({ kind: principalKind("internal-service",), granted: ["check:run",], },);
    expect(grants.has("check:run",),).toBe(true,);
    // An explicit list means EXACTLY those (never defaults-plus-list).
    expect(grants.has("finalize:merge",),).toBe(false,);
    expect(grants.size,).toBe(1,);
  });

  it("drops unknown names instead of guessing", () => {
    const grants = resolveRepoGrants({
      kind: principalKind("external-agent",),
      granted: ["worktree:spawn", "finalize:merge", "repo:read", "bogus", "",],
    },);

    expect(grants.has("worktree:spawn",),).toBe(true,);
    // finalize:merge exceeds what an external agent may hold — dropped.
    expect(grants.has("finalize:merge",),).toBe(false,);
    expect(grants.size,).toBe(1,);
  });

  it("a user principal stays capability-free even with a grant list", () => {
    const grants = resolveRepoGrants({
      kind: principalKind("user",),
      granted: ["repo:write", "finalize:merge",],
    },);

    expect(grants.size,).toBe(0,);
  });
});

describe("chat_branches capability grants — persistence + fail-closed", () => {
  const USER = "grants-user";
  const ACTOR = "grants-actor";
  const CHAT = "grants-chat";
  const BRANCH = "grants-branch";

  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    fixture = await createTestDb();
    db = fixture.db;
    await insertUsers(db, USER, "Grants User", { id: USER, },);
    await insertActors(db, "Grants Actor", { id: ACTOR, user_id: USER, owner_id: USER, },);
    await insertChats(db, CHAT, USER, { id: CHAT, },);
    await insertChatParticipants(db, CHAT, ACTOR, { role_in_chat: "owner", },);
    const root = await insertMessages(db, CHAT, ACTOR, "user", "root",);
    await insertChatBranches(db, CHAT, root, "branch", { id: BRANCH, },);
  },);

  beforeEach(async () => {
    await db.updateTable("chat_branches",).set({ capability_grants: null, },).execute();
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  it("persists the authored list verbatim and reads it back", async () => {
    await saveChatBranchGrants({
      database: db,
      branchId: BRANCH,
      granted: ["check:run", "bogus",],
    },);

    expect(await loadChatBranchGrants({ database: db, branchId: BRANCH, },),).toEqual(["check:run", "bogus",],);
  });

  it("intersects stored grants with the kind defaults and drops unknown strings", async () => {
    await saveChatBranchGrants({
      database: db,
      branchId: BRANCH,
      granted: ["worktree:spawn", "finalize:merge", "repo:read", "bogus",],
    },);

    const grants = await resolveChatBranchGrants({
      database: db,
      branchId: BRANCH,
      kind: principalKind("external-agent",),
    },);

    expect([...grants,],).toEqual(["worktree:spawn",],);
  });

  it("a user stays capability-free and a row without grants keeps the defaults", async () => {
    await saveChatBranchGrants({
      database: db,
      branchId: BRANCH,
      granted: ["repo:write",],
    },);

    const user = await resolveChatBranchGrants({
      database: db,
      branchId: BRANCH,
      kind: principalKind("user",),
    },);

    expect(user.size,).toBe(0,);

    await db.updateTable("chat_branches",).set({ capability_grants: null, },)
      .where("id", "=", BRANCH,).execute();

    const defaults = await resolveChatBranchGrants({
      database: db,
      branchId: BRANCH,
      kind: principalKind("internal-service",),
    },);

    expect(defaults,).toEqual(new Set(DEFAULT_KIND_GRANTS["internal-service"],),);
  });
});

describe("holdsCapability — set membership over the resolved grants", () => {
  it("true when the set holds the required capability", () => {
    const grants = resolveRepoGrants({ kind: principalKind("internal-service",), },);
    expect(holdsCapability(grants, "check:run",),).toBe(true,);
    expect(holdsCapability(grants, "finalize:merge",),).toBe(true,);
  });

  it("false when the set lacks the capability", () => {
    const grants = resolveRepoGrants({ kind: principalKind("external-agent",), },);
    // worktree:spawn is held; repo:write never is for this kind.
    expect(holdsCapability(grants, "worktree:spawn",),).toBe(true,);
    expect(holdsCapability(grants, "repo:write",),).toBe(false,);
  });

  it("false for an absent capability on an empty set", () => {
    const grants = resolveRepoGrants({ kind: principalKind("user",), granted: ["repo:write",], },);
    expect(grants.size,).toBe(0,);
    expect(holdsCapability(grants, "worktree:spawn",),).toBe(false,);
  });
});
