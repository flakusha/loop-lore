// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the asset_text RAG producer (F5): create syncs a user-scoped
 * document, an active world link stamps world scope on the next sync
 * (RQ-6), alt_text updates re-ingest, and delete removes the document.
 */
import type { Kysely, } from "kysely";
import { AssetLinkEntity, AssetType, WorldVisibility, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { ingestRagDocument, } from "../../../../../src/rag/ingest/ingest";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import {
  insertAssets,
  insertChats,
  insertRagDocuments,
  insertUsers,
  insertWorlds,
} from "../../../../../src/test-utils/insert-helpers";
import { linkAsset, } from "./links";
import {
  ASSET_TEXT_SOURCE_KIND,
  assetRagText,
  removeAssetRagText,
  resolveAssetRagScope,
  restampAssetRagScope,
  syncAssetRagText,
} from "./rag-text";

import type { AssetRecord, } from "./types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Direct tests for the asset_text RAG producer (`rag-text.ts`): scope
 * resolution, scope re-stamping, sync degradation/skip paths, and removal.
 * Each test runs against its own in-memory DB so suites stay parallel-safe.
 */

const embed: EmbedFn = async () => new Float32Array([1, 0,],);

async function withDb(run: (db: Kysely<DB>,) => Promise<void>,): Promise<void> {
  const { db, sqlite, } = await createTestDb();
  try {
    await run(db,);
  } finally {
    sqlite.close();
  }
}

async function insertOwner(db: Kysely<DB>,): Promise<string> {
  const id = crypto.randomUUID();
  await insertUsers(db, `rag-owner-${id}`, "Rag Owner", { id, },);
  return id;
}

async function insertAsset(
  db: Kysely<DB>,
  ownerId: string,
  opts: { altText?: string | null; encryptionTier?: string; encryptedKeyId?: string | null } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insertInto("assets",).values({
    id,
    owner_id: ownerId,
    filename: "tavern.png",
    mime_type: "image/png",
    asset_type: "image",
    size_bytes: 128,
    storage_path: `assets/${id}`,
    alt_text: opts.altText ?? "a cozy tavern hall",
    encryption_tier: opts.encryptionTier ?? "public",
    encrypted_key_id: opts.encryptedKeyId ?? null,
  },).execute();

  return id;
}

async function storedAsset(db: Kysely<DB>, assetId: string,): Promise<AssetRecord> {
  return db.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirstOrThrow();
}

async function insertWorld(db: Kysely<DB>, ownerId: string, worldId: string,): Promise<void> {
  await insertWorlds(db, ownerId, "Rag World", { id: worldId, visibility: WorldVisibility.Private, },);
}

async function insertLink(
  db: Kysely<DB>,
  assetId: string,
  entityType: AssetLinkEntity,
  entityId: string,
): Promise<void> {
  await db.insertInto("asset_links",).values({
    asset_id: assetId,
    entity_type: entityType,
    entity_id: entityId,
    label: null,
  },).execute();
}
async function ragDocFor(db: Kysely<DB>, assetId: string, sourceKind: RagSourceKind = ASSET_TEXT_SOURCE_KIND,) {
  return db.selectFrom("rag_documents",).selectAll()
    .where("source_kind", "=", sourceKind,)
    .where("source_id", "=", assetId,)
    .executeTakeFirst();
}

describe("assetRagText", () => {
  test("joins trimmed alt text and filename; null when neither carries text", () => {
    expect(assetRagText({ alt_text: " cozy tavern ", filename: "tavern.png", },),).toBe("cozy tavern\ntavern.png",);
    expect(assetRagText({ alt_text: null, filename: "tavern.png", },),).toBe("tavern.png",);
    expect(assetRagText({ alt_text: "cozy tavern", filename: "  ", },),).toBe("cozy tavern",);
    expect(assetRagText({ alt_text: "  ", filename: "", },),).toBeNull();
  });
});

describe("resolveAssetRagScope", () => {
  test("unlinked asset resolves to the owner user scope only", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);

      expect(await resolveAssetRagScope(db, { id: assetId, owner_id: ownerId, },),)
        .toEqual({ userId: ownerId, },);
    },);
  });

  test("world and chat links stamp their scopes alongside the owner", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      const worldId = `world-${crypto.randomUUID()}`;
      const chatId = `chat-${crypto.randomUUID()}`;
      await insertWorld(db, ownerId, worldId,);
      await insertChats(db, "Rag Chat", ownerId, { id: chatId, },);
      await insertLink(db, assetId, AssetLinkEntity.World, worldId,);
      await insertLink(db, assetId, AssetLinkEntity.Chat, chatId,);

      expect(await resolveAssetRagScope(db, { id: assetId, owner_id: ownerId, },),)
        .toEqual({ userId: ownerId, worldId, chatId, },);
    },);
  });

  test("multiple world links resolve to the lexicographically first id", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      const worldA = `world-a-${crypto.randomUUID()}`;
      const worldB = `world-b-${crypto.randomUUID()}`;
      await insertWorld(db, ownerId, worldA,);
      await insertWorld(db, ownerId, worldB,);
      // Insert in reverse order so insertion order cannot masquerade as sorting.
      await insertLink(db, assetId, AssetLinkEntity.World, worldB,);
      await insertLink(db, assetId, AssetLinkEntity.World, worldA,);

      const scope = await resolveAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      expect(scope.worldId,).toBe(worldA,);
      expect(scope.chatId,).toBeUndefined();
    },);
  });

  test("owner change is honoured from the passed asset fields", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const newOwnerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);

      const scope = await resolveAssetRagScope(db, { id: assetId, owner_id: newOwnerId, },);
      expect(scope.userId,).toBe(newOwnerId,);
    },);
  });
});

describe("restampAssetRagScope", () => {
  test("stamps link scopes onto the stored document and clears them on unlink", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      const worldId = `world-${crypto.randomUUID()}`;
      await insertWorld(db, ownerId, worldId,);
      await syncAssetRagText(db, await storedAsset(db, assetId,), embed,);
      expect((await ragDocFor(db, assetId,))?.scope_world_id,).toBeNull();

      await insertLink(db, assetId, AssetLinkEntity.World, worldId,);
      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      const stamped = await ragDocFor(db, assetId,);
      expect(stamped?.scope_user_id,).toBe(ownerId,);
      expect(stamped?.scope_world_id,).toBe(worldId,);

      await db.deleteFrom("asset_links",).where("asset_id", "=", assetId,).execute();
      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      expect((await ragDocFor(db, assetId,))?.scope_world_id,).toBeNull();
    },);
  });

  test("restamp follows an owner change on the stored document", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const newOwnerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      await syncAssetRagText(db, await storedAsset(db, assetId,), embed,);

      await restampAssetRagScope(db, { id: assetId, owner_id: newOwnerId, },);
      expect((await ragDocFor(db, assetId,))?.scope_user_id,).toBe(newOwnerId,);
    },);
  });

  test("no document exists: restamp creates nothing", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);

      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);

      const docs = await db.selectFrom("rag_documents",).select("id",).execute();
      expect(docs.length,).toBe(0,);
    },);
  });

  test("unchanged scope leaves scope columns and content identity untouched", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      await syncAssetRagText(db, await storedAsset(db, assetId,), embed,);
      const before = await ragDocFor(db, assetId,);

      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);

      const after = await ragDocFor(db, assetId,);
      expect(after?.scope_user_id,).toBe(before?.scope_user_id,);
      expect(after?.scope_world_id,).toBe(before?.scope_world_id,);
      expect(after?.scope_chat_id,).toBe(before?.scope_chat_id,);
      expect(after?.content_hash,).toBe(before?.content_hash,);
      expect(after?.chunk_count,).toBe(before?.chunk_count,);
    },);
  });
});

describe("syncAssetRagText", () => {
  test("encrypted assets are skipped entirely (no document stored)", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const tieredId = await insertAsset(db, ownerId, { encryptionTier: "encrypted", },);
      const keyedId = await insertAsset(db, ownerId, { encryptedKeyId: "key-1", },);

      await syncAssetRagText(db, await storedAsset(db, tieredId,), embed,);
      await syncAssetRagText(db, await storedAsset(db, keyedId,), embed,);

      expect(await ragDocFor(db, tieredId,),).toBeUndefined();
      expect(await ragDocFor(db, keyedId,),).toBeUndefined();
    },);
  });

  test("asset whose text empties out removes its stored document", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      await syncAssetRagText(db, await storedAsset(db, assetId,), embed,);
      expect(await ragDocFor(db, assetId,),).toBeDefined();

      const emptied = { ...await storedAsset(db, assetId,), alt_text: null, filename: "", };
      await syncAssetRagText(db, emptied, embed,);

      expect(await ragDocFor(db, assetId,),).toBeUndefined();
    },);
  });

  test("embedder failure degrades to a lexical-only document", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      const failingEmbed: EmbedFn = () => Promise.reject(new Error("provider unavailable",),);

      await syncAssetRagText(db, await storedAsset(db, assetId,), failingEmbed,);

      const doc = await ragDocFor(db, assetId,);
      expect(doc,).toBeDefined();
      const chunks = await db.selectFrom("rag_chunks",).selectAll()
        .where("document_id", "=", doc!.id,).execute();

      expect(chunks.length,).toBeGreaterThan(0,);
      const embeddings = await db.selectFrom("rag_chunk_embeddings",).selectAll()
        .where("chunk_id", "in", chunks.map((c,) => c.id),).execute();

      expect(embeddings.length,).toBe(0,);
    },);
  });
});

describe("removeAssetRagText", () => {
  test("deletes only that asset's asset_text document; other assets and kinds untouched", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = await insertAsset(db, ownerId,);
      const otherAssetId = await insertAsset(db, ownerId,);
      await syncAssetRagText(db, await storedAsset(db, assetId,), embed,);
      await syncAssetRagText(db, await storedAsset(db, otherAssetId,), embed,);
      const manual = await ingestRagDocument(db, embed, {
        sourceKind: "manual",
        sourceId: assetId,
        text: "hand-written note sharing the asset id",
        scope: { userId: ownerId, },
      },);

      expect(manual.status,).toBe("ingested",);

      await removeAssetRagText(db, assetId,);

      expect(await ragDocFor(db, assetId,),).toBeUndefined();
      expect(await ragDocFor(db, otherAssetId,),).toBeDefined();
      expect(await ragDocFor(db, assetId, "manual",),).toBeDefined();

      // Removal is idempotent: a second call leaves the survivors untouched.
      await removeAssetRagText(db, assetId,);
      expect(await ragDocFor(db, otherAssetId,),).toBeDefined();
      expect(await ragDocFor(db, assetId, "manual",),).toBeDefined();
    },);
  });
});
const describeReal = describe;
  /** Seed one user + one bare asset row (no RAG document yet). */
  async function seedAsset(
    db: Kysely<DB>,
    username: string,
  ): Promise<{ assetId: string; ownerId: string }> {
    const ownerId = crypto.randomUUID();
    await insertUsers(db, `rag-scope-${username}`, "Scope Owner", { id: ownerId, },);
    const assetId = await insertAssets(
      db,
      ownerId,
      `${username}.png`,
      "image/png",
      AssetType.Image,
      10,
      `raw/${username}.png`,
    );

    return { assetId, ownerId, };
  }

  /** Seed one asset_text RAG document for an asset via the real ingest path. */
  function seedDoc(db: Kysely<DB>, assetId: string, text: string,) {
    return ingestRagDocument(db, embed, {
      sourceKind: ASSET_TEXT_SOURCE_KIND,
      sourceId: assetId,
      text,
    },);
  }

  test("resolveAssetRagScope: an unlinked asset is user-scoped only", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "unlinked",);
      expect(await resolveAssetRagScope(db, { id: assetId, owner_id: ownerId, },),).toEqual({ userId: ownerId, },);
    } finally {
      sqlite.close();
    }
  });

  test("resolveAssetRagScope: world and chat links stamp their axes", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "linked",);
      const worldId = `world-${crypto.randomUUID()}`;
      await insertWorlds(db, ownerId, "Linked World", { id: worldId, visibility: WorldVisibility.Private, },);
      // entity_id carries no FK for chat links, so a bare id exercises the chat axis.
      await linkAsset({ database: db, assetId, link: { entityType: AssetLinkEntity.World, entityId: worldId, }, },);
      await linkAsset({ database: db, assetId, link: { entityType: AssetLinkEntity.Chat, entityId: "chat-0001", }, },);

      expect(await resolveAssetRagScope(db, { id: assetId, owner_id: ownerId, },),).toEqual(
        { userId: ownerId, worldId, chatId: "chat-0001", },
      );
    } finally {
      sqlite.close();
    }
  });

  test("resolveAssetRagScope: multiple links of one type take the lexicographically first id", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "multi",);
      const worldB = `world-${crypto.randomUUID()}`;
      const worldA = `world-${crypto.randomUUID()}`;
      const [first, second,] = [worldB, worldA,].sort();
      await linkAsset({ database: db, assetId, link: { entityType: AssetLinkEntity.World, entityId: worldB, }, },);
      await linkAsset({ database: db, assetId, link: { entityType: AssetLinkEntity.World, entityId: worldA, }, },);

      const scope = await resolveAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      expect(scope.worldId,).toBe(first,);
      expect(first,).not.toBe(second,);
    } finally {
      sqlite.close();
    }
  });

  test("resolveAssetRagScope: another asset\u2019s links do not leak into the scope", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId: linkedId, ownerId, } = await seedAsset(db, "leak-a",);
      const { assetId: bareId, ownerId: ownerId2, } = await seedAsset(db, "leak-b",);
      const worldId = `world-${crypto.randomUUID()}`;
      await insertWorlds(db, ownerId, "Leak World", { id: worldId, visibility: WorldVisibility.Private, },);
      await linkAsset({
        database: db,
        assetId: linkedId,
        link: { entityType: AssetLinkEntity.World, entityId: worldId, },
      },);

      expect(await resolveAssetRagScope(db, { id: bareId, owner_id: ownerId2, },),).toEqual({ userId: ownerId2, },);
    } finally {
      sqlite.close();
    }
  });

  test("restampAssetRagScope: re-stamps the world axis from the current links", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "restamp",);
      const worldId = `world-${crypto.randomUUID()}`;
      await insertWorlds(db, ownerId, "Restamp World", { id: worldId, visibility: WorldVisibility.Private, },);
      await insertRagDocuments(db, ASSET_TEXT_SOURCE_KIND, assetId, "hash", "ready", 1000, 1000,);

      await linkAsset({ database: db, assetId, link: { entityType: AssetLinkEntity.World, entityId: worldId, }, },);
      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);

      const doc = await ragDocFor(db, assetId,);
      expect(doc?.scope_user_id,).toBe(ownerId,);
      expect(doc?.scope_world_id,).toBe(worldId,);
      expect(doc?.scope_chat_id,).toBeNull();
      expect(doc?.updated_at,).toBeGreaterThan(1000,);
    } finally {
      sqlite.close();
    }
  });


  test("restampAssetRagScope: an unchanged scope is a true no-op (row byte-identical)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "restamp-same",);
      await insertRagDocuments(db, ASSET_TEXT_SOURCE_KIND, assetId, "hash", "ready", 1000, 1000,);

      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      const afterFirst = await ragDocFor(db, assetId,);
      expect(afterFirst?.scope_user_id,).toBe(ownerId,);
      expect(afterFirst?.updated_at,).toBeGreaterThan(1000,);

      // Reset the timestamp to a known-past value; a second identical restamp
      // is a true no-op: the row, updated_at included, is byte-identical.
      await db.updateTable("rag_documents",).set({ updated_at: 1000, },)
        .where("source_kind", "=", ASSET_TEXT_SOURCE_KIND,).where("source_id", "=", assetId,).execute();
      const beforeSecond = await ragDocFor(db, assetId,);
      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);

      const afterSecond = await ragDocFor(db, assetId,);
      expect(afterSecond,).toEqual(beforeSecond,);
      expect(afterSecond?.updated_at,).toBe(1000,);
    } finally {
      sqlite.close();
    }
  });
  test("restampAssetRagScope: an asset without a document is a no-op", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "restamp-empty",);
      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      expect(await ragDocFor(db, assetId,),).toBeUndefined();
      expect((await db.selectFrom("rag_documents",).select("id",).execute()).length,).toBe(0,);
    } finally {
      sqlite.close();
    }
  });

  test("removeAssetRagText: deletes exactly the target asset\u2019s document and cascades its chunks", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId: targetId, } = await seedAsset(db, "remove-a",);
      const { assetId: otherId, } = await seedAsset(db, "remove-b",);
      expect((await seedDoc(db, targetId, "target text",)).status,).toBe("ingested",);
      expect((await seedDoc(db, otherId, "other text",)).status,).toBe("ingested",);

      await removeAssetRagText(db, targetId,);

      expect(await ragDocFor(db, targetId,),).toBeUndefined();
      expect(await ragDocFor(db, otherId,),).toBeDefined();
      const chunks = await db.selectFrom("rag_chunks",).select("document_id",).execute();
      expect(chunks.map((c,) => c.document_id),).not.toContain(targetId,);
    } finally {
      sqlite.close();
    }
  });

  test("removeAssetRagText: idempotent second call and unknown asset id are no-ops", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, } = await seedAsset(db, "remove-idem",);
      expect((await seedDoc(db, assetId, "idempotent text",)).status,).toBe("ingested",);

      await removeAssetRagText(db, assetId,);
      // Second removal: nothing stored, no throw.
      await removeAssetRagText(db, assetId,);
      // Never-seen identity: no throw.
      await removeAssetRagText(db, `missing-${crypto.randomUUID()}`,);

      expect(await ragDocFor(db, assetId,),).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  test("removeAssetRagText: a whitespace-only source id is a no-op (never deletes stored rows)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      // A row whose raw source_id is whitespace only: the remove path trims
      // and short-circuits, so this row must survive untouched.
      await insertRagDocuments(db, ASSET_TEXT_SOURCE_KIND, "   ", "hash", "ready", 1000, 1000,);
      await removeAssetRagText(db, "   ",);
      const rows = await db.selectFrom("rag_documents",).select("source_id",).execute();
      expect(rows.length,).toBe(1,);
      expect(rows[0]?.source_id,).toBe("   ",);
    } finally {
      sqlite.close();
    }
  });
