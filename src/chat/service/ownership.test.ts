// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for `transferOwnership` (chat ownership transfer).
 *
 * Covers:
 *   - Success path (existing participant): ownership flips, previous owner demoted,
 *     audit log + notifications emitted.
 *   - Success path (auto-invite): new owner inserted as `role_in_chat = owner`.
 *   - Authority: non-owner non-admin cannot transfer (forbidden).
 *   - Validation: self-transfer / already-current-owner rejected.
 *   - Audit: log_entries row written with `event_type = chat_ownership_transferred`.
 *   - Notifications: two `NotificationType.System` rows created (one for previous
 *     owner, one for new owner).
 *   - Transaction rollback on conflict (simulated by handing the service an
 *     already-closed DB handle).
 *
 * TODO(chat-ownership): the rollback-on-conflict bullet above has no test — add it (plus an
 * admin-path test for the can() bypass), and fix "target already current owner" to actually hit
 * that branch with an admin requester instead of re-testing the self-transfer guard.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { ChatParticipantRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { addChatOwner, removeChatOwner, } from "./owners";
import { isChatOwner, listOwnerUserIds, } from "./owners-core";
import { transferOwnership, } from "./ownership";

const OWNER_ID = randomUUID();
const PARTICIPANT_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const STRANGER_ID = randomUUID();
const CHAT_ID = randomUUID();
const CHAT_NO_OWNER_ID = randomUUID();

let db: Kysely<DB>;

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());

  // Seed users
  const userFixtures: Array<{ id: string; name: string }> = [
    { id: OWNER_ID, name: "Owner", },
    { id: PARTICIPANT_ID, name: "Participant", },
    { id: OUTSIDER_ID, name: "Outsider", },
    { id: STRANGER_ID, name: "Stranger", },
  ];

  for (const { id, name, } of userFixtures) {
    await insertUsers(db, `${name.toLowerCase()}-${id}`, name, { id, } as never,);
    await insertActors(db, name, { id, user_id: id, owner_id: id, } as never,);
  }

  // Chat with valid owner + 1 participant
  await insertChats(db, "Chat", OWNER_ID, { id: CHAT_ID, } as never,);
  await insertChatParticipants(db, CHAT_ID, OWNER_ID, { role_in_chat: ChatParticipantRole.Owner, },);
  await insertChatParticipants(db, CHAT_ID, PARTICIPANT_ID, { role_in_chat: ChatParticipantRole.Member, },);

  // Chat whose original creator is a non-participant (so transfer can promote)
  await insertChats(db, "No Owner Chat", OWNER_ID, { id: CHAT_NO_OWNER_ID, } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

/**
 * Reset CHAT_ID to a known baseline: OWNER owns it, PARTICIPANT is a member,
 * every other participant/join side-effect from prior tests is wiped. Run this
 * in `beforeEach` so each test starts from the same state regardless of order
 * or filter selection (`bun test -t …`).
 */
async function resetChat(): Promise<void> {
  await db
    .updateTable("chats",)
    .set({ created_by: OWNER_ID, },)
    .where("id", "=", CHAT_ID,)
    .execute();

  await db
    .updateTable("chat_participants",)
    .set({ role_in_chat: ChatParticipantRole.Owner, },)
    .where("chat_id", "=", CHAT_ID,)
    .where("actor_id", "=", OWNER_ID,)
    .execute();

  await db
    .updateTable("chat_participants",)
    .set({ role_in_chat: ChatParticipantRole.Member, },)
    .where("chat_id", "=", CHAT_ID,)
    .where("actor_id", "=", PARTICIPANT_ID,)
    .execute();

  await db
    .deleteFrom("chat_participants",)
    .where("chat_id", "=", CHAT_ID,)
    .where("actor_id", "not in", [OWNER_ID, PARTICIPANT_ID,],)
    .execute();

  // Owners set back to the baseline: exactly the creator (post-cutover the
  // owners set is the single source of authority — no created_by fallback).
  await db.deleteFrom("chat_owners",).where("chat_id", "=", CHAT_ID,).execute();
  await db.insertInto("chat_owners",).values({ chat_id: CHAT_ID, user_id: OWNER_ID, },).execute();

  await db.deleteFrom("notifications",).where("link", "=", `/chat/${CHAT_ID}`,).execute();

  await db.deleteFrom("log_entries",).where("entity_id", "=", CHAT_ID,).execute();
}

describe("transferOwnership", () => {
  beforeEach(resetChat,);

  test("transfers ownership to existing participant; swaps the owners set and demotes previous owner", async () => {
    const beforeChat = await db.selectFrom("chats",).select("created_by",).where("id", "=", CHAT_ID,)
      .executeTakeFirstOrThrow();

    expect(beforeChat.created_by,).toBe(OWNER_ID,);

    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: PARTICIPANT_ID,
      reason: "stepping down",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.result.previousOwnerId,).toBe(OWNER_ID,);
    expect(result.result.newOwnerId,).toBe(PARTICIPANT_ID,);
    expect(result.result.autoInvited,).toBe(false,);

    // created_by is the frozen creator record — the transfer must NOT flip it.
    const afterChat = await db.selectFrom("chats",).select("created_by",).where("id", "=", CHAT_ID,)
      .executeTakeFirstOrThrow();

    expect(afterChat.created_by,).toBe(OWNER_ID,);

    // Ownership moved inside the owners set: requester out, target in.
    const owners = await db
      .selectFrom("chat_owners",)
      .select("user_id",)
      .where("chat_id", "=", CHAT_ID,)
      .execute();

    expect(owners.map((o,) => o.user_id),).toEqual([PARTICIPANT_ID,],);

    const roles = await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "role_in_chat",],)
      .where("chat_id", "=", CHAT_ID,)
      .execute();

    const roleById = Object.fromEntries(roles.map((r,) => [r.actor_id, r.role_in_chat,]),);
    expect(roleById[PARTICIPANT_ID],).toBe(ChatParticipantRole.Owner,);
    expect(roleById[OWNER_ID],).toBe(ChatParticipantRole.Member,);
  });

  test("writes an audit log_entries row with event_type = chat_ownership_transferred", async () => {
    // Self-contained setup: OWNER → PARTICIPANT, observe the resulting audit row.
    // No dependency on prior-test leftovers; `beforeEach(resetChat)` ensures
    // OWNER owns the chat at test start.
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: PARTICIPANT_ID,
      reason: "audit-test fixture",
    },);

    expect(result.ok,).toBe(true,);

    const logs = await db
      .selectFrom("log_entries",)
      .select(["event_type", "entity_type", "entity_id", "meta",],)
      .where("event_type", "=", "chat_ownership_transferred",)
      .where("entity_id", "=", CHAT_ID,)
      .orderBy("timestamp", "desc",)
      .limit(1,)
      .execute();

    expect(logs,).toHaveLength(1,);
    const meta = JSON.parse(logs[0]!.meta ?? "{}",) as Record<string, unknown>;
    expect(meta.previous_owner_id,).toBe(OWNER_ID,);
    expect(meta.new_owner_id,).toBe(PARTICIPANT_ID,);
    expect(meta.reason,).toBe("audit-test fixture",);
  });

  test("auto-invites a non-participant with role_in_chat = owner", async () => {
    // OUTSIDER_ID has an actors row but no chat_participants row for CHAT_ID
    const before = await db
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OUTSIDER_ID,)
      .executeTakeFirst();

    expect(before,).toBeUndefined();

    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: OUTSIDER_ID,
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.result.autoInvited,).toBe(true,);

    const row = await db
      .selectFrom("chat_participants",)
      .select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OUTSIDER_ID,)
      .executeTakeFirstOrThrow();

    expect(row.role_in_chat,).toBe(ChatParticipantRole.Owner,);
    // State cleanup is handled by `beforeEach(resetChat)` — no in-test rollback needed.
  });

  test("forbidden: non-owner non-admin cannot transfer", async () => {
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID,
      requesterRole: "user",
      newOwnerId: PARTICIPANT_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("forbidden",);
  });

  test("bad_request: self-transfer rejected", async () => {
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: OWNER_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("yourself",);
  });

  test("bad_request: target already current owner (admin-bypass hits the explicit branch)", async () => {
    // Self-guard rejects user→user-self; the `previousOwnerId === newOwnerId` branch
    // is reached only when an admin transfers to the chat's current owner.
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID, // not the owner, not a participant
      requesterRole: "admin", // bypasses checkChatSettingsAccess
      newOwnerId: OWNER_ID, // → previousOwnerId === newOwnerId
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("already the current owner",);
  });

  test("200 admin-bypass: admin who is not creator nor participant can transfer ownership", async () => {
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID, // admin but not a participant
      requesterRole: "admin",
      newOwnerId: PARTICIPANT_ID,
      reason: "compliance audit",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.result.previousOwnerId,).toBe(OWNER_ID,);
    expect(result.result.newOwnerId,).toBe(PARTICIPANT_ID,);
    expect(result.result.autoInvited,).toBe(false,);

    // Admin transfers clear the whole set (legacy reassignment) and grant the
    // target; the frozen creator record stays untouched.
    const owners = await db
      .selectFrom("chat_owners",)
      .select("user_id",)
      .where("chat_id", "=", CHAT_ID,)
      .execute();

    expect(owners.map((o,) => o.user_id),).toEqual([PARTICIPANT_ID,],);

    const afterChat = await db.selectFrom("chats",).select("created_by",).where("id", "=", CHAT_ID,)
      .executeTakeFirstOrThrow();

    expect(afterChat.created_by,).toBe(OWNER_ID,);
  });

  test("not_found: unknown chat id", async () => {
    const result = await transferOwnership(db, {
      chatId: randomUUID(),
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: PARTICIPANT_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
  });

  test("not_found: bogus new-owner id returns not_found before the tx", async () => {
    // randomUUID() is never seeded as an actor: the up-front actors probe
    // rejects it instead of dying on the participants FK deep in the tx.
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: randomUUID(),
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
  });

  test("concurrent transfers: exactly one wins; loser fails without partial writes", async () => {
    // OWNER fires two transfers at once (→ PARTICIPANT, → OUTSIDER).
    // Awaits yield between the two flows, so their pre-tx reads and
    // transactions interleave the way concurrent HTTP requests do.
    // Exactly one conditional `created_by` flip can match: the winner
    // commits, the loser fails (conflict guard, or the authority check
    // if it read post-commit) — never silently last-writer-wins.
    const [toParticipant, toOutsider,] = await Promise.all([
      transferOwnership(db, {
        chatId: CHAT_ID,
        requesterId: OWNER_ID,
        requesterRole: "user",
        newOwnerId: PARTICIPANT_ID,
      },),
      transferOwnership(db, {
        chatId: CHAT_ID,
        requesterId: OWNER_ID,
        requesterRole: "user",
        newOwnerId: OUTSIDER_ID,
      },),
    ],);

    const winners = [toParticipant, toOutsider,].filter((o,) => o.ok);
    expect(winners.length,).toBe(1,);
    const winner = winners[0]!;
    if (!winner.ok) { return; }

    const owners = await db
      .selectFrom("chat_owners",)
      .select("user_id",)
      .where("chat_id", "=", CHAT_ID,)
      .execute();

    expect(owners.map((o,) => o.user_id),).toEqual([winner.result.newOwnerId,],);

    const roles = await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "role_in_chat",],)
      .where("chat_id", "=", CHAT_ID,)
      .execute();

    const roleById = Object.fromEntries(roles.map((r,) => [r.actor_id, r.role_in_chat,]),);
    expect(roleById[winner.result.newOwnerId],).toBe(ChatParticipantRole.Owner,);

    // Single winner ⇒ single audit row; the loser wrote nothing.
    const auditRows = await db
      .selectFrom("log_entries",)
      .select(["user_id", "meta",],)
      .where("entity_id", "=", CHAT_ID,)
      .where("event_type", "=", "chat_ownership_transferred",)
      .execute();

    expect(auditRows.length,).toBe(1,);
  });

  test("post-transfer: reconcileModeratorGrants invoked exactly once with correct ids", async () => {
    // mock.module stubs the `./access` module so the import bound into
    // ownership.ts resolves to a counting spy. Bun re-evaluates the
    // module graph on dynamic import, so the spy actually intercepts.
    const realAccess = await import("./access");
    // Value-snapshot BEFORE the mock: bun rewrites the namespace's live bindings
    // on mock.module, so a bare-namespace restore would hand later files the spy.
    const realAccessSnapshot: Record<string, unknown> = { ...realAccess, };
    const calls: unknown[][] = [];
    mock.module("./access", () => ({
      ...realAccessSnapshot,
      reconcileModeratorGrants: (dbArg: unknown, chatId: string, previousOwnerId: string, newOwnerId: string,) => {
        calls.push([dbArg, chatId, previousOwnerId, newOwnerId,],);
        return Promise.resolve();
      },
    }),);

    const ownership = await import("./ownership?spy=" + Date.now());
    try {
      const result = await ownership.transferOwnership(db, {
        chatId: CHAT_ID,
        requesterId: OWNER_ID,
        requesterRole: "user",
        newOwnerId: PARTICIPANT_ID,
      },);

      expect(result.ok,).toBe(true,);
      expect(calls.length,).toBe(1,);
      expect(calls[0]?.[1],).toBe(CHAT_ID,);
      expect(calls[0]?.[2],).toBe(OWNER_ID,);
      expect(calls[0]?.[3],).toBe(PARTICIPANT_ID,);
    } finally {
      mock.module("./access", () => realAccessSnapshot,);
    }
  });

  // ── Coverage-gap tests (defense-in-depth branches the existing suite misses) ──

  test("post-transfer: reconcileModeratorGrants throw is logged but does not roll back", async () => {
    const realAccess = await import("./access");
    // Value-snapshot BEFORE the mock (see the sibling spy test above).
    const realAccessSnapshot: Record<string, unknown> = { ...realAccess, };
    let callCount = 0;
    mock.module("./access", () => ({
      ...realAccessSnapshot,
      reconcileModeratorGrants: () => {
        callCount += 1;
        return Promise.reject(new Error("synthetic reconcile failure",),);
      },
    }),);

    const ownership = await import("./ownership?thrown=" + Date.now());
    try {
      const result = await ownership.transferOwnership(db, {
        chatId: CHAT_ID,
        requesterId: OWNER_ID,
        requesterRole: "user",
        newOwnerId: PARTICIPANT_ID,
      },);

      expect(result.ok,).toBe(true,);
      expect(callCount,).toBe(1,);
      // The owners-set swap must survive the reconcile failure.
      const owners = await db
        .selectFrom("chat_owners",)
        .select("user_id",)
        .where("chat_id", "=", CHAT_ID,)
        .execute();

      expect(owners.map((o,) => o.user_id),).toEqual([PARTICIPANT_ID,],);
    } finally {
      mock.module("./access", () => realAccessSnapshot,);
    }
  });

  test("autoInvite branch: outsider with actor row but no chat_participants row is invited", async () => {
    // OUTSIDER_ID has actors row but no chat_participants row for CHAT_ID
    // (resetChat wipes it). Drive the autoInvite INSERT path explicitly.
    const before = await db
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OUTSIDER_ID,)
      .executeTakeFirst();

    expect(before,).toBeUndefined();

    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: OUTSIDER_ID,
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.result.autoInvited,).toBe(true,);

    const row = await db
      .selectFrom("chat_participants",)
      .select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OUTSIDER_ID,)
      .executeTakeFirstOrThrow();

    expect(row.role_in_chat,).toBe(ChatParticipantRole.Owner,);
  });

  test("actorExists probe: invalid newOwnerId returns not_found before the tx", async () => {
    // Use a UUID that has no actors row at all.
    const UNKNOWN_ID = randomUUID();
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: UNKNOWN_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
    expect(result.error.message,).toContain("actor not found",);
  });

  test("already-current-owner branch: target equal to current owner is rejected", async () => {
    // The 'previousOwnerId === newOwnerId' branch fires when newOwnerId equals
    // the chat's current created_by. CHAT_NO_OWNER_ID has OWNER_ID as creator;
    // admin (PARTICIPANT_ID) tries to transfer to OWNER_ID (the current owner).
    const result = await transferOwnership(db, {
      chatId: CHAT_NO_OWNER_ID,
      requesterId: PARTICIPANT_ID,
      requesterRole: "admin",
      newOwnerId: OWNER_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("already the current owner",);
  });

  /**
   * Regression: newOwnerId names an ACTOR; chats.created_by is the frozen
   * creator record (users.id). An adopted character actor (owner_id set,
   * user_id null) must transfer by granting its owning user an owners row,
   * not the actor id (which tripped the FK → 400).
   */
  test("transfer to an adopted character actor grants its owning user an owners row", async () => {
    const adopterId = randomUUID();
    const characterActorId = randomUUID();
    await insertUsers(db, `adopter-${adopterId}`, "Adopter", { id: adopterId, } as never,);
    await insertActors(db, "Adopted Hero", {
      id: characterActorId,
      user_id: null,
      owner_id: adopterId,
    } as never,);

    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: characterActorId,
    },);

    expect(result.ok,).toBe(true,);
    const owners = await db.selectFrom("chat_owners",).select("user_id",).where("chat_id", "=", CHAT_ID,)
      .execute();

    expect(owners.map((o,) => o.user_id),).toEqual([adopterId,],);

    // The participant rows still identify actors, not users.
    const participant = await db.selectFrom("chat_participants",).select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,).where("actor_id", "=", characterActorId,)
      .executeTakeFirst();

    expect(participant?.role_in_chat,).toBe(ChatParticipantRole.Owner,);
  });

  test("transfer to an actor with no owning user is a 400, not an FK failure", async () => {
    const orphanActorId = randomUUID();
    await insertActors(db, "Orphan Actor", { id: orphanActorId, } as never,);

    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: orphanActorId,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("no owning user",);
  });

  test("reason longer than 500 chars is truncated in the audit meta", async () => {
    const reason = "r".repeat(600,);
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: PARTICIPANT_ID,
      reason,
    },);

    expect(result.ok,).toBe(true,);

    const logs = await db
      .selectFrom("log_entries",)
      .select("meta",)
      .where("event_type", "=", "chat_ownership_transferred",)
      .where("entity_id", "=", CHAT_ID,)
      .orderBy("timestamp", "desc",)
      .limit(1,)
      .execute();

    const meta = JSON.parse(logs[0]!.meta ?? "{}",) as Record<string, unknown>;
    expect(meta.reason,).toBe("r".repeat(500,),);
  });
});

describe("owner demotion resolves user → actor", () => {
  beforeEach(resetChat,);

  test("admin transfer that revokes all owners demotes every co-owner participant row", async () => {
    const coUserId = randomUUID();
    const coActorId = randomUUID();
    await insertUsers(db, `co-${coUserId}`, "CoOwner", { id: coUserId, } as never,);
    await insertActors(db, "CoOwner", { id: coActorId, user_id: coUserId, owner_id: coUserId, } as never,);
    await insertChatParticipants(db, CHAT_ID, coActorId, { role_in_chat: ChatParticipantRole.Owner, },);
    await db.insertInto("chat_owners",).values({ chat_id: CHAT_ID, user_id: coUserId, },).execute();

    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID,
      requesterRole: "admin",
      newOwnerId: PARTICIPANT_ID,
      reason: "admin reassignment",
    },);

    expect(result.ok,).toBe(true,);
    const row = await db.selectFrom("chat_participants",).select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,).where("actor_id", "=", coActorId,).executeTakeFirstOrThrow();

    expect(row.role_in_chat,).toBe(ChatParticipantRole.Member,);
  });

  test("removeChatOwner demotes the persona actor that addChatOwner promoted", async () => {
    const personaUserId = randomUUID();
    const personaActorId = randomUUID();
    await insertUsers(db, `persona-${personaUserId}`, "Persona", { id: personaUserId, } as never,);
    await insertActors(
      db,
      "Persona",
      { id: personaActorId, user_id: personaUserId, owner_id: personaUserId, } as never,
    );

    const added = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: personaActorId,
    },);

    expect(added.ok,).toBe(true,);

    const removed = await removeChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      userId: personaUserId,
    },);

    expect(removed.ok,).toBe(true,);

    const row = await db.selectFrom("chat_participants",).select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,).where("actor_id", "=", personaActorId,).executeTakeFirstOrThrow();

    expect(row.role_in_chat,).toBe(ChatParticipantRole.Member,);
  });
});

describe("transferOwnership — tx error mapping (stubbed db)", () => {
  /**
   * Minimal Kysely stub: selectFrom returns canned rows, transaction()
   * throws a synthetic error so interpretTransferError's mapping is
   * exercised without a real database.
   * @param txError
   */
  function stubDb(txError: Error,): Kysely<DB> {
    const chain = (row: unknown, list: unknown = { numUpdatedRows: 1, },): unknown => {
      const c: Record<string, unknown> = {
        executeTakeFirst: async () => row,
        execute: async () => list,
      };

      c.select = () => c;
      c.where = () => c;
      c.set = () => c;
      return c;
    };

    return {
      selectFrom: (table: string,) =>
        chain(
          table === "chats"
            ? { id: CHAT_ID, created_by: OWNER_ID, }
            : table === "actors"
            ? { user_id: PARTICIPANT_ID, owner_id: null, }
            : table === "chat_owners"
            ? { user_id: OWNER_ID, }
            : { actor_id: PARTICIPANT_ID, role_in_chat: "member", },
          table === "chat_owners" ? [] : undefined,
        ),
      transaction: () => ({
        execute: async () => {
          throw txError;
        },
      }),
    } as unknown as Kysely<DB>;
  }

  test("generic tx error maps to 'Transfer failed; transaction rolled back'", async () => {
    const result = await transferOwnership(stubDb(new Error("synthetic tx failure",),), {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID,
      requesterRole: "admin",
      newOwnerId: PARTICIPANT_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("Transfer failed",);
  });

  test("lost TOCTOU race maps to 'changed concurrently; refresh and retry'", async () => {
    const result = await transferOwnership(
      stubDb(new Error("chat-ownership-concurrent-modification",),),
      {
        chatId: CHAT_ID,
        requesterId: STRANGER_ID,
        requesterRole: "admin",
        newOwnerId: PARTICIPANT_ID,
      },
    );

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("changed concurrently",);
  });
});

/**
 * Owners-set operations (epic-chat-multi-ownership,
 * TASK-chat-owners-service-owners-set-ops-generalizing-transfer).
 *
 * Parallel-safety contract: the file shares one private `:memory:` DB
 * created in `beforeAll`; `resetChat` (beforeEach) restores the CHAT_ID
 * baseline — chats, participants, chat_owners, notifications, audit rows —
 * so every test is order-independent.
 */
async function settleNotifications(): Promise<void> {
  // NotificationService.emit is fire-and-forget (`void create().catch`);
  // one macrotask lets the inserts land deterministically.
  await new Promise((resolve,) => setTimeout(resolve, 25,));
}

/**
 * @returns owner user ids for CHAT_ID, sorted
 */
async function chatOwners(): Promise<string[]> {
  return listOwnerUserIds(db, CHAT_ID,);
}

describe("owners set (addChatOwner / removeChatOwner / isChatOwner)", () => {
  beforeEach(resetChat,);

  test("isChatOwner is rows-only post-cutover: baseline creator true, stranger false; empty set denies all", async () => {
    // Baseline: exactly the creator's seeded row carries authority.
    expect(await chatOwners(),).toEqual([OWNER_ID,],);
    expect(await isChatOwner(db, CHAT_ID, OWNER_ID,),).toBe(true,);
    expect(await isChatOwner(db, CHAT_ID, STRANGER_ID,),).toBe(false,);

    // No created_by fallback: with the set emptied even the creator is denied.
    await db.deleteFrom("chat_owners",).where("chat_id", "=", CHAT_ID,).execute();
    expect(await isChatOwner(db, CHAT_ID, OWNER_ID,),).toBe(false,);

    const added = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "admin",
      actorId: PARTICIPANT_ID,
    },);

    expect(added.ok,).toBe(true,);
    expect(await isChatOwner(db, CHAT_ID, PARTICIPANT_ID,),).toBe(true,);
  });

  test("transferOwnership maintains the owners set: grant new, revoke previous", async () => {
    const result = await transferOwnership(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      newOwnerId: PARTICIPANT_ID,
    },);

    expect(result.ok,).toBe(true,);

    expect(await chatOwners(),).toEqual([PARTICIPANT_ID,],);
    expect(await isChatOwner(db, CHAT_ID, PARTICIPANT_ID,),).toBe(true,);
    expect(await isChatOwner(db, CHAT_ID, OWNER_ID,),).toBe(false,);
  });

  test("addChatOwner grants co-ownership: owners, participant role, audit, notifications", async () => {
    const result = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
      reason: "co-work",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }

    expect(result.result.owners,).toEqual([OWNER_ID, PARTICIPANT_ID,].sort(),);
    expect(result.result.autoInvited,).toBe(false,);

    const role = await db.selectFrom("chat_participants",).select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,).where("actor_id", "=", PARTICIPANT_ID,)
      .executeTakeFirstOrThrow();

    expect(role.role_in_chat,).toBe("owner",);

    const audit = await db.selectFrom("log_entries",).select(["event_type", "meta",],)
      .where("entity_id", "=", CHAT_ID,).where("event_type", "=", "chat_owner_added",)
      .executeTakeFirstOrThrow();

    const meta = JSON.parse(audit.meta ?? "{}",) as { owners?: string[]; user_id?: string; reason?: string };
    expect(meta.user_id,).toBe(PARTICIPANT_ID,);
    expect(meta.owners,).toEqual([OWNER_ID, PARTICIPANT_ID,].sort(),);
    expect(meta.reason,).toBe("co-work",);

    await settleNotifications();
    const notes = await db.selectFrom("notifications",).select("user_id",)
      .where("link", "=", `/chat/${CHAT_ID}`,).execute();

    expect(new Set(notes.map((n,) => n.user_id),),).toEqual(new Set([OWNER_ID, PARTICIPANT_ID,],),);
  });

  test("addChatOwner refuses duplicates (row member and creator)", async () => {
    const first = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
    },);

    expect(first.ok,).toBe(true,);

    const dup = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
    },);

    expect(dup.ok,).toBe(false,);
    if (dup.ok) { return; }
    expect(dup.error.code,).toBe("bad_request",);
    expect(dup.error.message,).toContain("already an owner",);

    const creator = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: OWNER_ID,
    },);

    expect(creator.ok,).toBe(false,);
  });

  test("addChatOwner enforces the MAX_CHAT_OWNERS cap", async () => {
    for (const actorId of [PARTICIPANT_ID, STRANGER_ID,]) {
      const ok = await addChatOwner(db, { chatId: CHAT_ID, requesterId: OWNER_ID, requesterRole: "user", actorId, },);
      expect(ok.ok,).toBe(true,);
    }

    expect(await chatOwners(),).toEqual([OWNER_ID, PARTICIPANT_ID, STRANGER_ID,].sort(),);

    const capped = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: OUTSIDER_ID,
    },);

    expect(capped.ok,).toBe(false,);
    if (capped.ok) { return; }
    expect(capped.error.code,).toBe("bad_request",);
    expect(capped.error.message,).toContain("maximum",);
    expect(await chatOwners(),).toHaveLength(3,);
  });

  test("addChatOwner authority: stranger forbidden, admin bypasses", async () => {
    const denied = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
    },);

    expect(denied.ok,).toBe(false,);
    if (denied.ok) { return; }
    expect(denied.error.code,).toBe("forbidden",);

    const admin = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: STRANGER_ID,
      requesterRole: "admin",
      actorId: PARTICIPANT_ID,
    },);

    expect(admin.ok,).toBe(true,);
  });

  test("addChatOwner auto-invites a non-participant with role owner", async () => {
    const result = await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: OUTSIDER_ID,
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.result.autoInvited,).toBe(true,);

    const row = await db.selectFrom("chat_participants",).select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,).where("actor_id", "=", OUTSIDER_ID,)
      .executeTakeFirstOrThrow();

    expect(row.role_in_chat,).toBe("owner",);
  });

  test("removeChatOwner refuses to remove the last remaining owner", async () => {
    // Fresh chat: only the creator's seeded row — removal must refuse.
    const result = await removeChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      userId: OWNER_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("last remaining owner",);
    expect(await isChatOwner(db, CHAT_ID, OWNER_ID,),).toBe(true,);
  });

  test("removeChatOwner removes a co-owner: owners, demotion, audit, notification", async () => {
    await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
    },);

    const result = await removeChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      userId: PARTICIPANT_ID,
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.result.owners,).toEqual([OWNER_ID,],);

    const role = await db.selectFrom("chat_participants",).select("role_in_chat",)
      .where("chat_id", "=", CHAT_ID,).where("actor_id", "=", PARTICIPANT_ID,)
      .executeTakeFirstOrThrow();

    expect(role.role_in_chat,).toBe("member",);

    const audit = await db.selectFrom("log_entries",).select("event_type",)
      .where("entity_id", "=", CHAT_ID,).where("event_type", "=", "chat_owner_removed",)
      .executeTakeFirstOrThrow();

    expect(audit.event_type,).toBe("chat_owner_removed",);

    await settleNotifications();
    const notes = await db.selectFrom("notifications",).select("user_id",)
      .where("link", "=", `/chat/${CHAT_ID}`,).execute();

    // Remaining owners (OWNER) are notified; PARTICIPANT is out of the set.
    expect(notes.map((n,) => n.user_id),).toContain(OWNER_ID,);
  });

  test("removeChatOwner refuses a user who is not an owner", async () => {
    const result = await removeChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      userId: STRANGER_ID,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("bad_request",);
    expect(result.error.message,).toContain("not an owner",);
  });

  test("concurrent last-two-owner removals: exactly one commits", async () => {
    await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
    },);

    expect(await chatOwners(),).toEqual([OWNER_ID, PARTICIPANT_ID,].sort(),);

    // Each owner resigns concurrently; SQLite serializes the transactions,
    // so the second sees a single remaining owner and refuses.
    const [a, b,] = await Promise.all([
      removeChatOwner(db, { chatId: CHAT_ID, requesterId: OWNER_ID, requesterRole: "user", userId: OWNER_ID, },),
      removeChatOwner(db, {
        chatId: CHAT_ID,
        requesterId: PARTICIPANT_ID,
        requesterRole: "user",
        userId: PARTICIPANT_ID,
      },),
    ],);

    const outcomes = [a, b,];
    expect(outcomes.filter((o,) => o.ok),).toHaveLength(1,);
    expect(outcomes.filter((o,) => !o.ok),).toHaveLength(1,);
    expect(await chatOwners(),).toHaveLength(1,);
  });

  test("concurrent removals of the SAME owner: exactly one commits", async () => {
    await addChatOwner(db, {
      chatId: CHAT_ID,
      requesterId: OWNER_ID,
      requesterRole: "user",
      actorId: PARTICIPANT_ID,
    },);

    const [byOwner, bySelf,] = await Promise.all([
      removeChatOwner(db, { chatId: CHAT_ID, requesterId: OWNER_ID, requesterRole: "user", userId: PARTICIPANT_ID, },),
      removeChatOwner(db, {
        chatId: CHAT_ID,
        requesterId: PARTICIPANT_ID,
        requesterRole: "user",
        userId: PARTICIPANT_ID,
      },),
    ],);

    const outcomes = [byOwner, bySelf,];
    expect(outcomes.filter((o,) => o.ok),).toHaveLength(1,);
    expect(await chatOwners(),).toEqual([OWNER_ID,],);
  });
});
