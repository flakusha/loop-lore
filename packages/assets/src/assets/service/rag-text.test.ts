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
import type { EmbedFn, } from "../../../../../src/rag/ingest/types";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../../../../src/test-utils/insert-helpers";
import { describePristine, } from "../../../../../src/test-utils/pristine";
import { makeMinimalPng, } from "../test-helpers";
import { createAsset, } from "./create";
import { deleteAsset, } from "./delete";
import { deleteAssetLink, linkAsset, unlinkAsset, } from "./links";
import { assetRagText, syncAssetRagText, } from "./rag-text";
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
