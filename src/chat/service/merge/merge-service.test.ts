/**
 * Tests for merge orchestration — initiate (FEA-2026-047).
 *
 * Coverage: draft creation with graph resolution, idempotency replay,
 * fewer-than-two-tips rejection, cross-chat tip rejection (IDOR),
 * overlay preview stored in metadata for deterministic modes.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { beforeAll, describe, expect, test, } from "bun:test";
import { sql, } from "kysely";
import { randomUUID, } from "node:crypto";
import { MessageRole, } from "../../../db/enums";
import { createLogger, } from "../../../logger";
import { createTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../../test-utils/insert-helpers";
import { MergeMode, } from "./merge-criteria";
import { initiateMerge, } from "./merge-service";
import { insertMergeRow, listSources, loadMerge, } from "./merge-store";

describe("merge-service initiate", () => {
  let tdb: TestDb;
  let chatId: string;
  let actorId: string;
  let rootId: string;
  let midId: string;
  let tipA: string;
  let tipB: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    const { db, } = tdb;
    actorId = randomUUID();
    chatId = randomUUID();
    await insertUsers(db, `actor-${actorId}`, "Actor", { id: actorId, } as never,);
    await insertActors(db, "Actor", { id: actorId, user_id: actorId, owner_id: actorId, } as never,);
    await insertChats(db, "Merge Service", actorId, { id: chatId, type: "direct", mode: "direct", } as never,);
    rootId = await insertMessages(db, chatId, actorId, MessageRole.User, "root",);
    midId = await insertMessages(db, chatId, actorId, MessageRole.Assistant, "mid", { parent_id: rootId, } as never,);
    tipA = await insertMessages(db, chatId, actorId, MessageRole.Assistant, "tipA", { parent_id: midId, } as never,);
    tipB = await insertMessages(db, chatId, actorId, MessageRole.Assistant, "tipB", { parent_id: midId, } as never,);
  },);

  test("creates a draft merge with resolved sources", async () => {
    const result = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: tipB, },],
      },
    },);

    expect("ok" in result && result.ok,).toBe(true,);
    if (!("ok" in result)) { return; }
    expect(result.replayed,).toBe(false,);
    expect(result.baseMessageId,).toBe(midId,);
    expect(result.sources,).toHaveLength(2,);
    expect(result.sources[0]!.ordinal,).toBe(0,);
    expect(result.sources[1]!.ordinal,).toBe(1,);
    expect(result.sources[0]!.tailLength,).toBe(1,);

    const merge = await loadMerge(tdb.db, result.mergeId,);
    expect(merge!.status,).toBe("draft",);
    expect(await listSources(tdb.db, result.mergeId,),).toHaveLength(2,);
  });

  test("replays on a duplicate idempotency key", async () => {
    const key = `dup-${randomUUID()}`;
    const first = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: tipB, },],
        idempotencyKey: key,
      },
    },);

    const second = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: tipB, },],
        idempotencyKey: key,
      },
    },);

    expect("ok" in first && first.ok,).toBe(true,);
    expect("ok" in second && second.ok,).toBe(true,);
    if (!("ok" in first) || !("ok" in second)) { return; }
    expect(second.mergeId,).toBe(first.mergeId,);
    expect(second.replayed,).toBe(true,);
  });

  test("rejects fewer than two source tips", async () => {
    const result = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: tipA, },],
      },
    },);

    expect("ok" in result,).toBe(false,);
    if (!("ok" in result)) { expect(result.code,).toBe("bad_request",); }
  });

  test("rejects a tip that is not in the chat (IDOR)", async () => {
    const result = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: "nonexistent", },],
      },
    },);

    expect("ok" in result,).toBe(false,);
    if (!("ok" in result)) { expect(result.code,).toBe("not_found",); }
  });

  test("stores an overlay preview for deterministic modes", async () => {
    const result = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.SecondOverFirst,
        sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: tipB, },],
      },
    },);

    expect("ok" in result && result.ok,).toBe(true,);
    if (!("ok" in result)) { return; }
    const merge = await loadMerge(tdb.db, result.mergeId,);
    expect(merge!.metadata,).not.toBeNull();
    const parsed = JSON.parse(merge!.metadata!,) as { preview: { kind: string; hunks: unknown[] } };
    expect(parsed.preview.kind,).toBe("overlay",);
    expect(Array.isArray(parsed.preview.hunks,),).toBe(true,);
  });

  test("denies a non-member stranger on a public chat (no merge row)", async () => {
    const strangerId = randomUUID();
    await insertUsers(tdb.db, `stranger-${strangerId}`, "Stranger", { id: strangerId, } as never,);
    await insertActors(tdb.db, "Stranger", { id: strangerId, user_id: strangerId, owner_id: strangerId, } as never,);
    const publicChatId = randomUUID();
    await insertChats(tdb.db, "Public Merge", actorId, { id: publicChatId, visibility: "public", } as never,);
    const root = await insertMessages(tdb.db, publicChatId, actorId, MessageRole.User, "root",);
    const a = await insertMessages(
      tdb.db,
      publicChatId,
      actorId,
      MessageRole.Assistant,
      "a",
      { parent_id: root, } as never,
    );

    const b = await insertMessages(
      tdb.db,
      publicChatId,
      actorId,
      MessageRole.Assistant,
      "b",
      { parent_id: root, } as never,
    );

    const result = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId: publicChatId,
        actorId: strangerId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: a, }, { tipMessageId: b, },],
      },
    },);

    expect("ok" in result,).toBe(false,);
    if (!("ok" in result)) { expect(result.code,).toBe("not_found",); }
    const rows = await tdb.db.selectFrom("branch_merges",).select("id",).where("chat_id", "=", publicChatId,).execute();
    expect(rows,).toHaveLength(0,);
  });

  test("allows a participant member and an admin.chat holder on a public chat", async () => {
    const memberId = randomUUID();
    await insertUsers(tdb.db, `member-${memberId}`, "Member", { id: memberId, } as never,);
    await insertActors(tdb.db, "Member", { id: memberId, user_id: memberId, owner_id: memberId, } as never,);
    const publicChatId = randomUUID();
    await insertChats(tdb.db, "Public Merge 2", actorId, { id: publicChatId, visibility: "public", } as never,);
    await insertChatParticipants(tdb.db, publicChatId, memberId,);
    const root = await insertMessages(tdb.db, publicChatId, actorId, MessageRole.User, "root",);
    const a = await insertMessages(
      tdb.db,
      publicChatId,
      actorId,
      MessageRole.Assistant,
      "a",
      { parent_id: root, } as never,
    );

    const b = await insertMessages(
      tdb.db,
      publicChatId,
      actorId,
      MessageRole.Assistant,
      "b",
      { parent_id: root, } as never,
    );

    const memberResult = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId: publicChatId,
        actorId: memberId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: a, }, { tipMessageId: b, },],
      },
    },);

    expect("ok" in memberResult && memberResult.ok,).toBe(true,);

    const adminId = randomUUID();
    await insertUsers(tdb.db, `admin-${adminId}`, "Admin", { id: adminId, } as never,);
    await insertActors(tdb.db, "Admin", { id: adminId, user_id: adminId, owner_id: adminId, } as never,);
    const adminResult = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId: publicChatId,
        actorId: adminId,
        userRole: "admin",
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: a, }, { tipMessageId: b, },],
      },
    },);

    expect("ok" in adminResult && adminResult.ok,).toBe(true,);
  });

  test("a source-row failure mid-initiate leaves no merge row (atomic)", async () => {
    const before = await tdb.db.selectFrom("branch_merges",).select("id",).where("chat_id", "=", chatId,).execute();
    await sql`CREATE TRIGGER fail_merge_sources BEFORE INSERT ON branch_merge_sources BEGIN SELECT RAISE(ABORT, boom); END`
      .execute(tdb.db,);

    try {
      await expect(initiateMerge({
        database: tdb.db,
        config: {} as never,
        params: {
          chatId,
          actorId,
          userRole: null,
          mode: MergeMode.Combined,
          sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: tipB, },],
        },
      },),).rejects.toThrow();
    } finally {
      await sql`DROP TRIGGER IF EXISTS fail_merge_sources`.execute(tdb.db,);
    }

    const after = await tdb.db.selectFrom("branch_merges",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(after,).toHaveLength(before.length,);
  });

  test("pre-existing same-key row replays instead of erroring (race simulation)", async () => {
    // Method: single-connection test DB has no concurrency harness, so the
    // winning row is pre-inserted; initiate must return replayed:true for it
    // (the in-transaction unique-violation catch uses the same loader).
    const key = `race-${randomUUID()}`;
    const winnerId = await insertMergeRow(tdb.db, {
      chatId,
      baseMessageId: midId,
      mode: MergeMode.Combined,
      createdBy: actorId,
      idempotencyKey: key,
    },);

    const result = await initiateMerge({
      database: tdb.db,
      config: {} as never,
      params: {
        chatId,
        actorId,
        userRole: null,
        mode: MergeMode.Combined,
        sourceTips: [{ tipMessageId: tipA, }, { tipMessageId: tipB, },],
        idempotencyKey: key,
      },
    },);

    expect("ok" in result && result.ok,).toBe(true,);
    if ("ok" in result && result.ok) {
      expect(result.replayed,).toBe(true,);
      expect(result.mergeId,).toBe(winnerId,);
    }
  });
});
