// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the asset_text RAG producer (F5): create syncs a user-scoped
 * document, an active world link stamps world scope on the next sync
 * (RQ-6), alt_text updates re-ingest, and delete removes the document.
 */
import { afterAll, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { AssetLinkEntity, AssetType, WorldVisibility, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { ingestRagDocument, } from "../../../../../src/rag/ingest/ingest";
import type { EmbedFn, } from "../../../../../src/rag/ingest/types";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import {
  insertAssets,
  insertRagDocuments,
  insertUsers,
  insertWorlds,
} from "../../../../../src/test-utils/insert-helpers";
import { describePristine, } from "../../../../../src/test-utils/pristine";
import { makeMinimalPng, } from "../test-helpers";
import { createAsset, } from "./create";
import { deleteAsset, } from "./delete";
import { deleteAssetLink, linkAsset, unlinkAsset, } from "./links";
import {
  ASSET_TEXT_SOURCE_KIND,
  assetRagText,
  removeAssetRagText,
  resolveAssetRagScope,
  restampAssetRagScope,
  syncAssetRagText,
} from "./rag-text";
import { updateAssetMetadata, } from "./shares";

const embed: EmbedFn = async () => new Float32Array([1, 0,],);

const uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-rag-text-",),);
afterAll(() => {
  rmSync(uploadDir, { recursive: true, force: true, },);
},);

// createAsset is stubbed process-wide by another suite (see create.coverage.test.ts).
const describeReal = describePristine(createAsset, "createAsset",);

async function ragDocFor(db: Kysely<DB>, assetId: string,) {
  return db.selectFrom("rag_documents",).selectAll()
    .where("source_kind", "=", "asset_text",)
    .where("source_id", "=", assetId,)
    .executeTakeFirst();
}

describeReal("asset_text RAG producer", () => {
  test("assetRagText joins alt text and filename, null when empty", () => {
    expect(assetRagText({ alt_text: " cozy tavern ", filename: "tavern.png", },),).toBe("cozy tavern\ntavern.png",);
    expect(assetRagText({ alt_text: null, filename: "tavern.png", },),).toBe("tavern.png",);
    expect(assetRagText({ alt_text: "  ", filename: "", },),).toBeNull();
  });

  test("create ingests a user-scoped document; world link stamps world scope; delete removes it", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const ownerId = crypto.randomUUID();
      await insertUsers(db, `rag-owner-${ownerId}`, "Rag Owner", { id: ownerId, },);
      const worldId = `world-${crypto.randomUUID()}`;
      await insertWorlds(db, ownerId, "Rag World", { id: worldId, visibility: WorldVisibility.Private, },);

      const buffer = makeMinimalPng(2, 2,);
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        ragEmbed: embed,
        input: {
          ownerId,
          filename: "tavern.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
          altText: "a cozy tavern hall",
        },
      },);

      const created = await ragDocFor(db, asset.id,);
      expect(created?.scope_user_id,).toBe(ownerId,);
      expect(created?.scope_world_id,).toBeNull();
      expect(created?.scope_chat_id,).toBeNull();

      const chunks = await db.selectFrom("rag_chunks",).select("content",)
        .where("document_id", "=", created!.id,).execute();
      expect(chunks.map((c,) => c.content).join("\n",),).toContain("a cozy tavern hall",);

      const embeddingRows = await db
        .selectFrom("rag_chunk_embeddings",)
        .innerJoin("rag_chunks", "rag_chunks.id", "rag_chunk_embeddings.chunk_id",)
        .select("rag_chunk_embeddings.dimensions",)
        .where("rag_chunks.document_id", "=", created!.id,)
        .execute();
      expect(embeddingRows.length,).toBeGreaterThan(0,);
      expect(embeddingRows[0]?.dimensions,).toBe(2,);

      // Active world link: the next sync stamps world scope (RQ-6).
      await linkAsset({
        database: db,
        assetId: asset.id,
        link: { entityType: AssetLinkEntity.World, entityId: worldId, },
      },);
      // linkAsset itself re-stamps scope (no manual sync needed).
      const restamped = await ragDocFor(db, asset.id,);
      expect(restamped?.scope_world_id,).toBe(worldId,);

      const stored = await db.selectFrom("assets",).selectAll().where("id", "=", asset.id,).executeTakeFirstOrThrow();
      await syncAssetRagText(db, stored, embed,);

      const linked = await ragDocFor(db, asset.id,);
      expect(linked?.scope_user_id,).toBe(ownerId,);
      expect(linked?.scope_world_id,).toBe(worldId,);

      // alt_text update re-ingests through the metadata path.
      const updated = await updateAssetMetadata({
        database: db,
        assetId: asset.id,
        actorId: ownerId,
        alt_text: "a rainy dock",
        ragEmbed: embed,
      },);
      expect(updated?.alt_text,).toBe("a rainy dock",);
      const afterUpdate = await db.selectFrom("rag_chunks",).select("content",)
        .where("document_id", "=", created!.id,).execute();
      const joined = afterUpdate.map((c,) => c.content).join("\n",);
      expect(joined,).toContain("a rainy dock",);
      expect(joined,).not.toContain("a cozy tavern hall",);

      // Unlink re-stamps scope back to owner-only; relink + deleteAssetLink too.
      await unlinkAsset({
        database: db,
        assetId: asset.id,
        entityType: AssetLinkEntity.World,
        entityId: worldId,
      },);
      expect((await ragDocFor(db, asset.id,))?.scope_world_id,).toBeNull();

      await linkAsset({
        database: db,
        assetId: asset.id,
        link: { entityType: AssetLinkEntity.World, entityId: worldId, },
      },);
      expect((await ragDocFor(db, asset.id,))?.scope_world_id,).toBe(worldId,);
      expect(await deleteAssetLink({ database: db, assetId: asset.id, linkId: worldId, },),).toBe(true,);
      expect((await ragDocFor(db, asset.id,))?.scope_world_id,).toBeNull();

      // Delete removes the RAG document with the asset row.
      expect(await deleteAsset({ database: db, assetId: asset.id, uploadDir, },),).toBe(true,);
      expect(await ragDocFor(db, asset.id,),).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });
},);

describeReal("asset_text scope resolution, restamp and removal", () => {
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

  test("restampAssetRagScope: an unchanged scope still writes the row in place (updated_at refresh)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const { assetId, ownerId, } = await seedAsset(db, "restamp-same",);
      await insertRagDocuments(db, ASSET_TEXT_SOURCE_KIND, assetId, "hash", "ready", 1000, 1000,);

      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);
      const afterFirst = await ragDocFor(db, assetId,);
      expect(afterFirst?.scope_user_id,).toBe(ownerId,);
      expect(afterFirst?.updated_at,).toBeGreaterThan(1000,);

      // Reset the timestamp to a known-past value; a second identical restamp
      // still updates the row in place (scope-only write, no change detection).
      await db.updateTable("rag_documents",).set({ updated_at: 1000, },)
        .where("source_kind", "=", ASSET_TEXT_SOURCE_KIND,).where("source_id", "=", assetId,).execute();
      const beforeSecond = Date.now();
      await restampAssetRagScope(db, { id: assetId, owner_id: ownerId, },);

      const afterSecond = await ragDocFor(db, assetId,);
      expect(afterSecond?.scope_user_id,).toBe(ownerId,);
      expect(afterSecond?.updated_at,).toBeGreaterThanOrEqual(beforeSecond,);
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
},);
