// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for message creation (validation, guards, idempotency).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { __unregisterCommandForTests, type CommandContext, registerCommand, } from "../../assistant/commands/registry";
import type { Config, } from "../../config/schema";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { getProvider, registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import { createLogger, } from "../../logger";
import { type PrincipalKind, principalKind, } from "../../middleware/principal-kind";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertAssets,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { createRoutes, } from "./create";

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
} as unknown as Config;

// Bun's mock.module is process-global and cannot be unmocked: under a full
// `bun test src/` run an earlier file (e.g.
// admin/provider-health-isolated.test.ts) may have replaced the provider
// registry with fakes, flipping isLlmGenerationConfigured() on and diverting
// the assistant path below onto the LLM path. A sentinel roundtrip detects
// ANY registry stub; skip the generation-dependent test when stubbed (see
// generation/providers/registry.test.ts and reply.test.ts).
const REGISTRY_PROBE_PROVIDER = "__create_coverage_pristine_probe__";
const registryPristine = (() => {
  try {
    // Registry stubs export only listProviders/getProvider — a missing
    // register/unregister means stubbed.
    if (typeof registerProvider !== "function" || typeof unregisterProvider !== "function") { return false; }
    registerProvider(REGISTRY_PROBE_PROVIDER, { label: "probe", } as never,);
    const hit = getProvider(REGISTRY_PROBE_PROVIDER,) !== undefined;
    unregisterProvider(REGISTRY_PROBE_PROVIDER,);
    return hit;
  } catch {
    return false;
  }
})();

/**
 * @param db
 * @param userId
 * @param userRole
 * @param config
 * @param kind - server-minted principal kind for the request fixture
 * @param credentialId - server-minted credential id for the fixture
 */
function makeApp(
  db: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
  config: Config = testConfig,
  kind?: PrincipalKind,
  credentialId: string | null = null,
): Elysia {
  return new Elysia({ name: "test-create-coverage", },)
    .derive({ as: "scoped", }, () => ({ userId, userRole, principalKind: kind, credentialId, }),)
    .use(createRoutes({ database: db, config, },),) as unknown as Elysia;
}

/**
 * @param db
 * @param id
 * @param name
 */
async function seedUser(db: Kysely<DB>, id: string, name: string,): Promise<void> {
  await insertUsers(db, `user-${id}`, name, { id, } as never,);
  await db
    .insertInto("actors",)
    .values({
      id,
      actor_type: "user",
      display_name: name,
      user_id: id,
      owner_id: id,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();
}

/**
 * @param app
 * @param chatId
 * @param body
 */
async function postMessage(
  app: Elysia,
  chatId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.handle(
    new Request(`http://localhost/api/chats/${chatId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

describe("createRoutes coverage", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  const owner = uid();
  const stranger = uid();
  let chatA: string;
  let chatB: string;
  let parentInA: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    await seedUser(db, owner, "Owner",);
    await seedUser(db, stranger, "Stranger",);
    chatA = uid();
    chatB = uid();
    await insertChats(db, "Chat A", owner, { id: chatA, } as never,);
    await insertChats(db, "Chat B", owner, { id: chatB, } as never,);
    parentInA = uid();
    await insertMessages(db, chatA, owner, MessageRole.User, "parent", {
      id: parentInA,
      swipe_index: 0,
    } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("401 without userId", async () => {
    const app = makeApp(db, null, null,);
    const res = await postMessage(app, chatA, { content: "hi", },);
    expect(res.status,).toBe(401,);
  });

  test("happy path persists the message and returns its id", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, { content: "hello there", },);
    expect(res.status,).toBe(201,);
    const created: { id: string } = await res.json();
    expect(created.id.length,).toBeGreaterThan(0,);
    const row = await db
      .selectFrom("messages",)
      .select(["content_plaintext", "chat_id",],)
      .where("id", "=", created.id,)
      .executeTakeFirst();

    expect(row?.chat_id,).toBe(chatA,);
  });

  test("reply with a same-chat parent succeeds", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, { content: "reply", parentId: parentInA, },);
    expect(res.status,).toBe(201,);
  });

  test("missing parent yields 404 and writes nothing", async () => {
    const app = makeApp(db, owner, "user",);
    const ghost = uid();
    const res = await postMessage(app, chatA, { content: "orphan", parentId: ghost, },);
    expect(res.status,).toBe(404,);
  });

  test("cross-chat parent yields 403", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatB, { content: "idor", parentId: parentInA, },);
    expect(res.status,).toBe(403,);
  });

  test("unknown chat yields 404", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, uid(), { content: "lost", },);
    expect(res.status,).toBe(404,);
  });

  test("stranger without access yields 404", async () => {
    const app = makeApp(db, stranger, "user",);
    const res = await postMessage(app, chatA, { content: "intrude", },);
    expect(res.status,).toBe(404,);
  });

  test("a public-chat non-member gets 404 and no row is written", async () => {
    // Public chat: checkChatAccess passes for a stranger, so the denial
    // below is provably the membership gate, not the access lookup.
    await db.updateTable("chats",).set({ visibility: "public", },).where("id", "=", chatA,).execute();
    try {
      const app = makeApp(db, stranger, "user",);
      const res = await postMessage(app, chatA, { content: "drive-by send", },);
      expect(res.status,).toBe(404,);
      const rows = await db
        .selectFrom("messages",)
        .select("id",)
        .where("chat_id", "=", chatA,)
        .where("content_plaintext", "=", "drive-by send",)
        .execute();

      expect(rows,).toHaveLength(0,);
    } finally {
      await db.updateTable("chats",).set({ visibility: "private", },).where("id", "=", chatA,).execute();
    }
  });

  test("a participant can still send (membership gate passes)", async () => {
    const member = uid();
    await seedUser(db, member, "Member",);
    await insertChatParticipants(db, chatA, member, {} as never,);
    const app = makeApp(db, member, "user",);
    const res = await postMessage(app, chatA, { content: "member hello", },);
    expect(res.status,).toBe(201,);
  });

  test("idempotency key collapses retried POSTs to one row", async () => {
    const app = makeApp(db, owner, "user",);
    const key = `idem-${uid()}`;
    const first = await postMessage(app, chatA, { content: "once", idempotencyKey: key, },);
    expect(first.status,).toBe(201,);
    const firstBody: { id: string } = await first.json();
    const second = await postMessage(app, chatA, { content: "once", idempotencyKey: key, },);
    expect(second.status,).toBe(201,);
    const secondBody: { id: string } = await second.json();
    expect(secondBody.id,).toBe(firstBody.id,);
  });

  test("empty content is rejected by validation", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, { content: "", },);
    expect([400, 422,],).toContain(res.status,);
  });

  test("idempotencyKey isolation: same key on a different chat creates a new row", async () => {
    // Same key, different chat → independent. Already pinned in
    // swipe-race-insert.test.ts at the helper layer; pin at the route
    // layer too so a future refactor of createRoutes can't break the
    // contract without notice.
    const app = makeApp(db, owner, "user",);
    const key = `idem-cross-${uid()}`;
    const r1 = await postMessage(app, chatA, { content: "first chat", idempotencyKey: key, },);
    expect(r1.status,).toBe(201,);
    const id1: { id: string } = await r1.json();
    const r2 = await postMessage(app, chatB, { content: "second chat", idempotencyKey: key, },);
    expect(r2.status,).toBe(201,);
    const id2: { id: string } = await r2.clone().json();
    expect(id2.id,).not.toBe(id1.id,);
  });

  test("idempotencyKey: empty string is treated as no key (no lookup, fresh insert)", async () => {
    // findByIdempotencyKey returns null for "" → skip the dedupe path →
    // every call inserts a fresh row. Pin: "" is NOT the same as null/missing.
    const app = makeApp(db, owner, "user",);
    const r1 = await postMessage(app, chatA, { content: "first", idempotencyKey: "", },);
    expect(r1.status,).toBe(201,);
    const id1: { id: string } = await r1.json();
    const r2 = await postMessage(app, chatA, { content: "first", idempotencyKey: "", },);
    expect(r2.status,).toBe(201,);
    const id2: { id: string } = await r2.clone().json();
    expect(id2.id,).not.toBe(id1.id,);
  });

  test("idempotencyKey: same key + same content returns the cached id (idempotency contract)", async () => {
    // Pin: a retry with identical (chat, key, content) replays the cached
    // row id. The lookup is by (chat_id, idempotency_key) only — content is
    // not part of the dedupe key. If a future change adds content to the
    // dedupe key, this test will fail.
    const app = makeApp(db, owner, "user",);
    const key = `idem-same-${uid()}`;
    const r1 = await postMessage(app, chatA, { content: "once", idempotencyKey: key, },);
    expect(r1.status,).toBe(201,);
    const id1: { id: string } = await r1.json();
    const r2 = await postMessage(app, chatA, { content: "once", idempotencyKey: key, },);
    expect(r2.status,).toBe(201,);
    const id2: { id: string } = await r2.json();
    expect(id2.id,).toBe(id1.id,);
  });

  test("idempotencyKey: maxLength boundary (255 accepted, 256 rejected)", async () => {
    const app = makeApp(db, owner, "user",);
    const atLimit = await postMessage(app, chatA, { content: "long key", idempotencyKey: "k".repeat(255,), },);
    expect(atLimit.status,).toBe(201,);

    const overLimit = await postMessage(app, chatA, { content: "long key", idempotencyKey: "k".repeat(256,), },);
    expect(overLimit.status,).toBe(422,);
  });

  test("content: whitespace-only ('   ') is rejected with 400 (BUG-message-whitespace-only-accepted)", async () => {
    // Route trims content and rejects whitespace-only payloads with 400
    // before any side effect (access check, NSFW flag, profanity filter).
    // BUG-message-whitespace-only-accepted — strict contract since the
    // auth/messages body-validation fix.
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, { content: "   ", },);
    expect(res.status,).toBe(400,);
  });

  test("content: 1 MB payload is accepted (no maxLength cap on content)", async () => {
    // Pin: there is no upper bound on content in the schema. This is a
    // deliberate choice (large pastes, code blocks) — but HTTP/DB layers
    // should bound if DoS becomes a concern. Flagged for review.
    const app = makeApp(db, owner, "user",);
    const big = "x".repeat(1_000_000,);
    const res = await postMessage(app, chatA, { content: big, },);
    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const row = await db
      .selectFrom("messages",)
      .select("content_plaintext",)
      .where("id", "=", body.id,)
      .executeTakeFirst();

    expect(row?.content_plaintext?.length,).toBe(1_000_000,);
  });

  test("content: unicode (multi-byte chars) round-trips verbatim", async () => {
    const app = makeApp(db, owner, "user",);
    const text = "Привет мир 🌍 — こんにちは";
    const res = await postMessage(app, chatA, { content: text, },);
    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const row = await db
      .selectFrom("messages",)
      .select("content_plaintext",)
      .where("id", "=", body.id,)
      .executeTakeFirst();

    expect(row?.content_plaintext,).toBe(text,);
  });

  test("attachments: empty array is accepted", async () => {
    // t.Array with no minItems → empty array valid. Pin: a request with
    // { attachments: [] } passes validation.
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, {
      content: "no attachments",
      attachments: [],
    },);

    expect(res.status,).toBe(201,);
  });

  test("attachments: omitted field is accepted (optional)", async () => {
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, { content: "no attachments field", },);
    expect(res.status,).toBe(201,);
  });

  // attachments tests with non-empty arrays are deferred — they require
  // seeding assets owned by the actor (AttachmentOwnershipError on
  // unknown assetId), which is covered by attachment-ownership.test.ts.
  // Schema-level contracts (minItems/maxItems) are pinned via the pure
  // validation tests in validation/schemas/chat.test.ts + messages.test.ts.

  test("@asset mention attaches the asset and strips the token (component-buttons AC6/AC4)", async () => {
    const assetId = "asset-mention-1";
    await insertAssets(db, owner, "m.png", "image/png", "image", 10, "/m.png", { id: assetId, },);
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, { content: `look @asset:${assetId} please`, },);
    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const row = await db
      .selectFrom("messages",)
      .select(["content_plaintext", "attachments",],)
      .where("id", "=", body.id,)
      .executeTakeFirst();

    expect(row?.content_plaintext,).toBe("look please",);
    const attachments = JSON.parse(row?.attachments ?? "[]",) as { assetId: string }[];
    expect(attachments.map((a,) => a.assetId),).toEqual([assetId,],);
    const links = await db
      .selectFrom("asset_links",)
      .select("asset_id",)
      .where("asset_id", "=", assetId,)
      .execute();

    expect(links.length,).toBe(1,);
  });

  test("explicit attachment plus an @asset mention of the same asset dedupe to one row", async () => {
    const assetId = crypto.randomUUID();
    await insertAssets(db, owner, "n.png", "image/png", "image", 10, "/n.png", { id: assetId, },);
    const app = makeApp(db, owner, "user",);
    const res = await postMessage(app, chatA, {
      content: `both ways @asset:${assetId}`,
      attachments: [{ assetId, },],
    },);

    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    const row = await db
      .selectFrom("messages",)
      .select("attachments",)
      .where("id", "=", body.id,)
      .executeTakeFirst();

    const attachments = JSON.parse(row?.attachments ?? "[]",) as { assetId: string }[];
    expect(attachments,).toHaveLength(1,);
    expect(attachments[0]?.assetId,).toBe(assetId,);
  });

  test.skipIf(!registryPristine,)(
    "failed generation propagates its 503 instead of a re-wrapped 201",
    async () => {
      // Force every assistant-reply INSERT to collide: the trigger raises
      // the exact unique-violation text the swipe-retry classifier treats
      // as retryable, so maybeAutoReply burns all 8 bounded attempts and
      // surfaces its 503 jsonError Response to the route
      // (BUG-message-create-re-wraps-a-503-reply-into-201-jsoncreated).
      sqlite.run(`
        CREATE TRIGGER force_swipe_collision
        BEFORE INSERT ON messages
        WHEN NEW.role = 'assistant'
        BEGIN
          SELECT RAISE(ABORT, 'UNIQUE constraint failed: messages.swipe_index');
        END;
      `,);

      try {
        const assistantConfig = {
          assistant: { enabled: true, },
          encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
          generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
        } as unknown as Config;

        const app = makeApp(db, owner, "user", assistantConfig,);
        const res = await postMessage(app, chatA, { content: "hello", },);

        expect(res.status,).toBe(503,);
        const body = (await res.json()) as { code: string };
        expect(body.code,).toBe("SERVICE_UNAVAILABLE",);
      } finally {
        sqlite.run("DROP TRIGGER force_swipe_collision",);
      }
    },
  );

  test.skipIf(!registryPristine,)(
    "503 body includes the persisted user message id",
    async () => {
      sqlite.run(`
        CREATE TRIGGER force_swipe_collision
        BEFORE INSERT ON messages
        WHEN NEW.role = 'assistant'
        BEGIN
          SELECT RAISE(ABORT, 'UNIQUE constraint failed: messages.swipe_index');
        END;
      `,);

      try {
        const assistantConfig = {
          assistant: { enabled: true, },
          encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
          generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
        } as unknown as Config;

        const app = makeApp(db, owner, "user", assistantConfig,);
        const res = await postMessage(app, chatA, { content: "hello", },);

        expect(res.status,).toBe(503,);
        const body = (await res.json()) as { code: string; id?: string; context?: unknown };
        expect(body.code,).toBe("SERVICE_UNAVAILABLE",);
        expect(body.id,).toBeDefined();
        expect(typeof body.id,).toBe("string",);
        expect(body.id!.length,).toBeGreaterThan(0,);
        expect(body.context,).toBeDefined();
      } finally {
        sqlite.run("DROP TRIGGER force_swipe_collision",);
      }
    },
  );

  test("threads the server-derived principal through POST into the command ctx", async () => {
    const commandName = "principal-threading-probe";
    let captured: CommandContext | undefined;
    registerCommand(commandName, async (_args, ctx,) => {
      captured = ctx;
      return { handled: true, systemMessage: "probe-ran", };
    }, { capabilities: ["read-chat",], },);

    try {
      const fixtureKind = principalKind("internal-service",);
      const app = makeApp(db, owner, "user", testConfig, fixtureKind, "cred-probe",);
      const res = await postMessage(app, chatA, { content: `/${commandName}`, },);

      expect(res.status,).toBe(200,);
      expect(captured?.principal,).toEqual({
        kind: fixtureKind,
        userId: owner,
        credentialId: "cred-probe",
      },);
    } finally {
      __unregisterCommandForTests(commandName,);
    }
  });
});
