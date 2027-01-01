// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Quota-state read + admin override: owners see only their resources,
// admins see all and may reset windows; anonymous callers get 401 and
// non-admin override attempts get 403.
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { hashContent, } from "../../resource/external-storage";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { bindSharedQuotaEngine, getQuotaEngine, } from "../quota-engine";
import {
  handleBackupDelete,
  handleBackupHashes,
  handleBackupRestore,
  handleQuotaOverride,
  handleQuotaState,
} from "./quota-state";

let fixture: TestDb;

async function seedResource(id: string, owner: string,): Promise<void> {
  await fixture.db
    .insertInto("resource_records",)
    .values({
      id,
      owner_id: owner,
      type: "inference",
      provider: "mock",
      endpoint: "http://localhost",
      credential_ref: "ref",
      quota: '{"requestsPerMinute":2,"tokensPerMinute":100}',
      status: "active",
    },)
    .execute();
}

beforeAll(async () => {
  fixture = await createTestDb();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

describe("handleQuotaState", () => {
  test("returns 401 without a userId", async () => {
    const res = await handleQuotaState(fixture.db, undefined, null,);
    expect(res.status,).toBe(401,);
  });

  test("owners see only their resources with used vs ceiling", async () => {
    await seedResource("qr-owner-1", "owner-a",);
    await seedResource("qr-owner-2", "owner-b",);
    const res = await handleQuotaState(fixture.db, "owner-a", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { resources: { id: string }[]; isAdmin: boolean };
    expect(body.isAdmin,).toBe(false,);
    expect(body.resources.map((r,) => r.id),).toEqual(["qr-owner-1",],);
  });

  test("admins see every resource", async () => {
    const res = await handleQuotaState(fixture.db, "anyone", "admin",);
    const body = await res.json() as { resources: unknown[]; isAdmin: boolean };
    expect(body.isAdmin,).toBe(true,);
    expect(body.resources.length,).toBeGreaterThanOrEqual(2,);
  });

  test("spent counters surface overQuota", async () => {
    await seedResource("qr-spent", "owner-a",);
    await fixture.db
      .insertInto("resource_quota_counters",)
      .values({ resource_id: "qr-spent", window_start: String(Date.now(),), requests: 2, tokens: 0, },)
      .execute();

    const res = await handleQuotaState(fixture.db, "owner-a", "user",);
    const body = await res.json() as { resources: { id: string; overQuota: boolean }[] };
    expect(body.resources.find((r,) => r.id === "qr-spent")?.overQuota,).toBe(true,);
  });

  test("expired windows read back as zeroed, not overQuota", async () => {
    await seedResource("qr-expired", "owner-a",);
    await fixture.db
      .insertInto("resource_quota_counters",)
      .values({ resource_id: "qr-expired", window_start: String(Date.now() - 120_000,), requests: 2, tokens: 0, },)
      .execute();

    const res = await handleQuotaState(fixture.db, "owner-a", "user",);
    const body = await res.json() as {
      resources: { id: string; overQuota: boolean; dimensions: { key: string; used: number }[] }[];
    };

    const gauge = body.resources.find((r,) => r.id === "qr-expired");

    expect(gauge?.overQuota,).toBe(false,);
    expect(gauge?.dimensions.find((d,) => d.key === "requests")?.used,).toBe(0,);
  });
});

describe("handleBackupHashes", () => {
  test("two chat backups for one owner stay two per-backup entries", async () => {
    const payloadA = JSON.stringify({ chatId: "chat-a", },);
    const payloadB = JSON.stringify({ chatId: "chat-b", },);
    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-1",
        resource_type: "chat",
        owner_id: "backup-owner",
        content_hash: hashContent(payloadA,),
        payload: payloadA,
      },)
      .execute();

    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-1b",
        resource_type: "chat",
        owner_id: "backup-owner",
        content_hash: hashContent(payloadB,),
        payload: payloadB,
      },)
      .execute();

    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-2",
        resource_type: "asset",
        owner_id: "other-owner",
        content_hash: hashContent("{}",),
        payload: "{}",
      },)
      .execute();

    const res = await handleBackupHashes(fixture.db, "backup-owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      hashes: Record<
        string,
        {
          id: string;
          resourceType: string;
          resourceId: string;
          serverHash?: string;
          serverVersion?: number;
          hashMismatch?: boolean;
        }
      >;
    };

    expect(Object.keys(body.hashes,),).toEqual(["bh-1", "bh-1b",],);
    expect(body.hashes["bh-1"]?.serverHash,).toBe(hashContent(payloadA,),);
    expect(body.hashes["bh-1"]?.resourceId,).toBe("chat-a",);
    expect(body.hashes["bh-1"]?.hashMismatch,).toBeUndefined();
    expect(body.hashes["bh-1b"]?.serverHash,).toBe(hashContent(payloadB,),);
    expect(body.hashes["bh-1b"]?.resourceId,).toBe("chat-b",);
    expect(body.hashes["bh-1b"]?.hashMismatch,).toBeUndefined();
  });

  test("another user's backups are absent from the caller's list", async () => {
    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-scope-own",
        resource_type: "chat",
        owner_id: "scope-owner",
        content_hash: "111111",
        payload: JSON.stringify({ chatId: "chat-scope-own", },),
      },)
      .execute();

    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-scope-theirs",
        resource_type: "chat",
        owner_id: "scope-other",
        content_hash: "222222",
        payload: JSON.stringify({ chatId: "chat-scope-theirs", },),
      },)
      .execute();

    const res = await handleBackupHashes(fixture.db, "scope-owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { hashes: Record<string, { id: string }> };
    expect(Object.keys(body.hashes,),).toEqual(["bh-scope-own",],);
  });

  test("tampered payload yields recomputed serverHash and hashMismatch; intact row stays clean", async () => {
    const intactPayload = JSON.stringify({ chatId: "chat-intact", },);
    const tamperedPayload = JSON.stringify({ chatId: "chat-tampered", messages: ["edited",], },);
    const staleStoredHash = hashContent(JSON.stringify({ chatId: "chat-tampered", messages: ["original",], },),);

    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-intact",
        resource_type: "chat",
        owner_id: "hash-owner",
        content_hash: hashContent(intactPayload,),
        payload: intactPayload,
      },)
      .execute();

    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-tampered",
        resource_type: "chat",
        owner_id: "hash-owner",
        content_hash: staleStoredHash,
        payload: tamperedPayload,
      },)
      .execute();

    const res = await handleBackupHashes(fixture.db, "hash-owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      hashes: Record<string, { serverHash?: string; hashMismatch?: boolean; resourceId: string }>;
    };

    expect(body.hashes["bh-intact"]?.serverHash,).toBe(hashContent(intactPayload,),);
    expect(body.hashes["bh-intact"]?.hashMismatch,).toBeUndefined();
    expect(body.hashes["bh-intact"]?.resourceId,).toBe("chat-intact",);

    expect(body.hashes["bh-tampered"]?.serverHash,).toBe(hashContent(tamperedPayload,),);
    expect(body.hashes["bh-tampered"]?.serverHash,).not.toBe(staleStoredHash,);
    expect(body.hashes["bh-tampered"]?.hashMismatch,).toBe(true,);
    expect(body.hashes["bh-tampered"]?.resourceId,).toBe("chat-tampered",);
  });

  test("admin sees all backup hashes including other owners", async () => {
    const adminPayload = JSON.stringify({ chatId: "chat-admin-view", },);
    await fixture.db
      .insertInto("backup_records",)
      .values({
        id: "bh-admin-view",
        resource_type: "chat",
        owner_id: "admin-view-owner",
        content_hash: hashContent(adminPayload,),
        payload: adminPayload,
      },)
      .execute();

    const res = await handleBackupHashes(fixture.db, "some-admin", "admin",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { hashes: Record<string, { resourceId: string; hashMismatch?: boolean }> };
    expect(body.hashes["bh-admin-view"]?.resourceId,).toBe("chat-admin-view",);
    expect(body.hashes["bh-admin-view"]?.hashMismatch,).toBeUndefined();
  });
});

describe("handleBackupRestore", () => {
  async function seedBackup(
    id: string,
    owner: string,
    payload = JSON.stringify({ chatId: "chat-restore", },),
  ): Promise<void> {
    const { createHash, } = await import("node:crypto");
    const hash = createHash("sha256",).update(payload, "utf8",).digest("hex",);
    await fixture.db
      .insertInto("backup_records",)
      .values({
        id,
        resource_type: "chat",
        owner_id: owner,
        content_hash: hash,
        payload,
      },)
      .execute();
  }

  test("returns 401 without a userId", async () => {
    const res = await handleBackupRestore({ confirm: true, }, "bh-restore-1", fixture.db, undefined, null,);
    expect(res.status,).toBe(401,);
  });

  test("confirm missing is 400 and writes nothing", async () => {
    await seedBackup("bh-restore-missing", "restore-owner",);
    const res = await handleBackupRestore({}, "bh-restore-missing", fixture.db, "restore-owner", "user",);
    expect(res.status,).toBe(400,);
    const rows = await fixture.db
      .selectFrom("backup_records",)
      .select(["id",],)
      .where("owner_id", "=", "restore-owner",)
      .execute();

    expect(rows.length,).toBe(1,);
  });

  test("owner with confirm restores and records the recovery", async () => {
    const payload = JSON.stringify({
      chatId: "chat-restore-ok",
      messages: [{ id: "msg-restore-1", actor_id: "actor-restore", role: "user", content: "backed up", },],
    },);

    await seedBackup("bh-restore-ok", "restore-owner-ok", payload,);
    await fixture.db
      .insertInto("users",)
      .values({ id: "restore-owner-ok", username: "restore-owner", display_name: "Restore Owner", },)
      .execute();

    await fixture.db
      .insertInto("actors",)
      .values({ id: "actor-restore", display_name: "Restore Actor", },)
      .execute();

    await fixture.db
      .insertInto("chats",)
      .values({ id: "chat-restore-ok", name: "chat-restore-ok", created_by: "restore-owner-ok", },)
      .execute();

    await fixture.db
      .insertInto("messages",)
      .values({
        id: "msg-restore-1",
        chat_id: "chat-restore-ok",
        actor_id: "actor-restore",
        role: "user",
        content: "edited since the backup",
      },)
      .execute();

    const res = await handleBackupRestore(
      { confirm: true, },
      "bh-restore-ok",
      fixture.db,
      "restore-owner-ok",
      "user",
    );

    expect(res.status,).toBe(200,);
    const message = await fixture.db
      .selectFrom("messages",)
      .select("content",)
      .where("id", "=", "msg-restore-1",)
      .executeTakeFirst();

    expect(message?.content,).toBe("backed up",);
    const rows = await fixture.db
      .selectFrom("backup_records",)
      .select(["id", "payload",],)
      .where("owner_id", "=", "restore-owner-ok",)
      .execute();

    expect(rows.length,).toBe(2,);
  });

  test("a foreign id answers 404 exactly like an unknown id and writes nothing", async () => {
    await seedBackup("bh-restore-denied", "restore-owner-other",);
    const foreign = await handleBackupRestore(
      { confirm: true, },
      "bh-restore-denied",
      fixture.db,
      "restore-intruder",
      "user",
    );

    const unknown = await handleBackupRestore(
      { confirm: true, },
      "bh-restore-unknown",
      fixture.db,
      "restore-intruder",
      "user",
    );

    expect(foreign.status,).toBe(404,);
    expect(await foreign.text(),).toBe(await unknown.text(),);

    const written = await fixture.db
      .selectFrom("backup_records",)
      .select("id",)
      .where("owner_id", "=", "restore-intruder",)
      .execute();

    expect(written.length,).toBe(0,);

    const kept = await fixture.db
      .selectFrom("backup_records",)
      .select("id",)
      .where("id", "=", "bh-restore-denied",)
      .executeTakeFirst();

    expect(kept?.id,).toBe("bh-restore-denied",);
  });

  test("without confirm, a foreign id is 400 exactly like an unknown id", async () => {
    await seedBackup("bh-restore-denied-unconfirmed", "restore-owner-other",);
    const foreign = await handleBackupRestore(
      {},
      "bh-restore-denied-unconfirmed",
      fixture.db,
      "restore-intruder",
      "user",
    );

    const unknown = await handleBackupRestore({}, "bh-restore-unknown", fixture.db, "restore-intruder", "user",);

    expect(foreign.status,).toBe(400,);
    expect(await foreign.text(),).toBe(await unknown.text(),);
  });

  test("unknown backup is 404", async () => {
    const res = await handleBackupRestore(
      { confirm: true, },
      "bh-restore-nope",
      fixture.db,
      "restore-owner-ok",
      "user",
    );

    expect(res.status,).toBe(404,);
  });
});

describe("handleBackupDelete", () => {
  async function seedDeletable(id: string, owner: string,): Promise<void> {
    await fixture.db
      .insertInto("backup_records",)
      .values({ id, resource_type: "chat", owner_id: owner, content_hash: "h", payload: "{}", },)
      .execute();
  }

  async function rowExists(id: string,): Promise<boolean> {
    const row = await fixture.db.selectFrom("backup_records",).select("id",).where("id", "=", id,)
      .executeTakeFirst();

    return row !== undefined;
  }

  test("returns 401 without a userId", async () => {
    const res = await handleBackupDelete("bd-1", fixture.db, undefined,);
    expect(res.status,).toBe(401,);
  });

  test("owner deletes the stored backup object", async () => {
    await seedDeletable("bd-owner", "bd-owner-id",);
    const res = await handleBackupDelete("bd-owner", fixture.db, "bd-owner-id",);
    expect(res.status,).toBe(200,);
    expect(await rowExists("bd-owner",),).toBe(false,);
  });

  test("a foreign id answers 404 exactly like an unknown id and the object stays", async () => {
    await seedDeletable("bd-denied", "bd-owner-id",);
    const foreign = await handleBackupDelete("bd-denied", fixture.db, "bd-intruder",);
    const unknown = await handleBackupDelete("bd-unknown", fixture.db, "bd-intruder",);
    expect(foreign.status,).toBe(404,);
    expect(await foreign.text(),).toBe(await unknown.text(),);
    expect(await rowExists("bd-denied",),).toBe(true,);
  });

  test("unknown backup is 404", async () => {
    const res = await handleBackupDelete("bd-nope", fixture.db, "bd-owner-id",);
    expect(res.status,).toBe(404,);
  });

  test("a failed object delete is surfaced as 500 and leaves the row", async () => {
    await seedDeletable("bd-blocked", "bd-owner-id",);
    fixture.sqlite.exec(
      "CREATE TRIGGER block_backup_delete BEFORE DELETE ON backup_records " +
        "BEGIN SELECT RAISE(ABORT, 'simulated backup failure'); END;",
    );

    try {
      const res = await handleBackupDelete("bd-blocked", fixture.db, "bd-owner-id",);
      expect(res.status,).toBe(500,);
      const body = await res.json() as { error?: string };
      expect(body.error,).toBe("Backup delete failed",);
      expect(await rowExists("bd-blocked",),).toBe(true,);
    } finally {
      fixture.sqlite.exec("DROP TRIGGER block_backup_delete;",);
    }
  });
});

describe("handleQuotaOverride", () => {
  test("returns 401 without a userId", async () => {
    const res = await handleQuotaOverride({ resourceId: "x", }, fixture.db, undefined, null,);
    expect(res.status,).toBe(401,);
  });

  test("non-admins get 403", async () => {
    const res = await handleQuotaOverride({ resourceId: "qr-spent", }, fixture.db, "owner-a", "user",);
    expect(res.status,).toBe(403,);
  });

  test("admins reset the window", async () => {
    const res = await handleQuotaOverride({ resourceId: "qr-spent", }, fixture.db, "admin-1", "admin",);
    expect(res.status,).toBe(200,);
    const rows = await fixture.db
      .selectFrom("resource_quota_counters",)
      .select(["resource_id",],)
      .where("resource_id", "=", "qr-spent",)
      .execute();

    expect(rows.length,).toBe(0,);
  });

  test("override clears the shared engine's in-memory counter", async () => {
    // Seed both the DB row and the shared in-memory counter: without the
    // invalidateSharedQuota call the second-instance engine would keep
    // serving the stale count after the admin reset.
    bindSharedQuotaEngine(fixture.db,);
    try {
      const engine = getQuotaEngine();
      await fixture.db
        .insertInto("resource_quota_counters",)
        .values({ resource_id: "qr-shared-invalidate", window_start: String(Date.now(),), requests: 2, tokens: 0, },)
        .execute();

      await engine.readCounter("qr-shared-invalidate",);
      expect(engine.peek("qr-shared-invalidate",).requests,).toBe(2,);

      const res = await handleQuotaOverride({ resourceId: "qr-shared-invalidate", }, fixture.db, "admin-1", "admin",);
      expect(res.status,).toBe(200,);

      expect(engine.peek("qr-shared-invalidate",).requests,).toBe(0,);
    } finally {
      bindSharedQuotaEngine(null,);
    }
  });

  test("missing resourceId is 400", async () => {
    const res = await handleQuotaOverride({}, fixture.db, "admin-1", "admin",);
    expect(res.status,).toBe(400,);
  });

  test("unknown resourceId returns 404 and does not report success", async () => {
    const res = await handleQuotaOverride({ resourceId: "qr-does-not-exist", }, fixture.db, "admin-1", "admin",);
    expect(res.status,).toBe(404,);
    const body = await res.json() as { error?: string; ok?: boolean };
    expect(body.error,).toBe("quota counter not found",);
    expect(body.ok,).toBeUndefined();
  });
});
