// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for `src/rag/ingest/asset-producer.ts` against a real migrated
 * in-memory SQLite DB: create ingests, update reindexes, delete cascades, and
 * an unavailable embedder degrades to a lexical document instead of failing.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db";
import { AssetLinkEntity, AssetType, } from "../../db/enums-content";
import { ragCounterSamples, resetRagCounters, } from "../../observability/rag-counters";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertAssetLinks,
  insertAssets,
  insertChats,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { ASSET_TEXT_SOURCE_KIND, assetScope, assetText, syncAssetTexts, } from "./asset-producer";
import type { EmbedFn, } from "./types";

let fixture: TestDb;
let db: Kysely<DB>;
let owner: string;
let worldId: string;
let chatId: string;

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  owner = await insertUsers(db, "asset-owner", "Asset Owner",);
  worldId = await insertWorlds(db, owner, "Asset World",);
  chatId = await insertChats(db, "Asset Chat", owner, { world_id: worldId, },);
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

/** Deterministic fake embedding - three dimensions, no network. */
const fakeEmbed: EmbedFn = async (text,) => new Float32Array([text.length, 1, 0.5,],);

const failingEmbed: EmbedFn = () => Promise.reject(new Error("provider unavailable",),);

/**
 * @param filename
 * @param opts
 */
async function asset(filename: string, opts: { alt?: string; ownerId?: string } = {},): Promise<string> {
  return await insertAssets(
    db,
    opts.ownerId ?? owner,
    filename,
    "image/png",
    AssetType.Image,
    12,
    `/tmp/${crypto.randomUUID()}.png`,
    { alt_text: opts.alt ?? null, },
  );
}

/**
 * @param assetId
 */
async function docFor(assetId: string,) {
  return await db
    .selectFrom("rag_documents",)
    .selectAll()
    .where("source_kind", "=", ASSET_TEXT_SOURCE_KIND,)
    .where("source_id", "=", assetId,)
    .executeTakeFirst();
}

/**
 * @param documentId
 */
async function counts(documentId: string,) {
  const chunks = await db
    .selectFrom("rag_chunks",)
    .select("id",)
    .where("document_id", "=", documentId,)
    .execute();

  const vectors = await db
    .selectFrom("rag_chunk_embeddings",)
    .innerJoin("rag_chunks", "rag_chunks.id", "rag_chunk_embeddings.chunk_id",)
    .select("rag_chunk_embeddings.chunk_id",)
    .where("rag_chunks.document_id", "=", documentId,)
    .execute();

  return { chunks: chunks.length, vectors: vectors.length, };
}

describe("assetText", () => {
  test("prefers trimmed alt text and falls back to the filename", () => {
    expect(assetText("cat.png", "  A cat  ",),).toBe("A cat",);
    expect(assetText("cat.png", null,),).toBe("cat.png",);
    expect(assetText("cat.png", "   ",),).toBe("cat.png",);
  });
});

describe("assetScope", () => {
  test("adds world and chat only from links", () => {
    expect(assetScope("u1", [], new Map(),),).toEqual({ userId: "u1", },);
    const links = [
      { entity_type: AssetLinkEntity.Chat, entity_id: "chat-1", },
      { entity_type: AssetLinkEntity.World, entity_id: "world-2", },
    ];

    expect(assetScope("u1", links, new Map([["chat-1", "world-1",],],),),).toEqual({
      userId: "u1",
      chatId: "chat-1",
      worldId: "world-1",
    },);

    expect(assetScope("u1", links.slice(1,), new Map(),),).toEqual({ userId: "u1", worldId: "world-2", },);
  });
});

describe("syncAssetTexts", () => {
  test("create ingests with owner scope and embeddings", async () => {
    const id = await asset("sunset.png", { alt: "A red sunset over the sea", },);
    const summary = await syncAssetTexts(db, { embed: fakeEmbed, },);
    const doc = await docFor(id,);

    expect(summary.indexed,).toBeGreaterThan(0,);
    expect(doc?.title,).toBe("sunset.png",);
    expect(doc?.scope_user_id,).toBe(owner,);
    expect(doc?.scope_world_id,).toBeNull();
    const stored = await counts(doc!.id,);
    expect(stored.vectors,).toBe(stored.chunks,);
  });

  test("chat link contributes world and chat scope", async () => {
    const id = await asset("linked.png",);
    await insertAssetLinks(db, id, AssetLinkEntity.Chat, chatId,);
    await syncAssetTexts(db, { embed: fakeEmbed, },);
    const doc = await docFor(id,);

    expect(doc?.scope_chat_id,).toBe(chatId,);
    expect(doc?.scope_world_id,).toBe(worldId,);
  });

  test("update reindexes the document and replaces its chunks", async () => {
    const id = await asset("edit.png", { alt: "short", },);
    await syncAssetTexts(db, { embed: fakeEmbed, },);
    const before = await docFor(id,);
    const beforeCounts = await counts(before!.id,);

    await db.updateTable("assets",).set({ alt_text: "a much longer description now", },).where("id", "=", id,)
      .execute();

    const summary = await syncAssetTexts(db, { embed: fakeEmbed, },);
    const after = await docFor(id,);

    expect(summary.indexed,).toBeGreaterThan(0,);
    expect(after!.content_hash,).not.toBe(before!.content_hash,);
    expect(await counts(after!.id,),).toEqual(await counts(before!.id,),);
    expect(beforeCounts.chunks,).toBeGreaterThan(0,);
    const chunks = await db.selectFrom("rag_chunks",).select("content",).where("document_id", "=", after!.id,)
      .execute();

    expect(chunks.map((chunk,) => chunk.content).join(" ",),).toContain("a much longer description",);
  });

  test("delete removes the document, chunks, vectors and FTS rows", async () => {
    const id = await asset("gone.png",);
    await syncAssetTexts(db, { embed: fakeEmbed, },);
    const doc = await docFor(id,);

    await db.deleteFrom("assets",).where("id", "=", id,).execute();
    const summary = await syncAssetTexts(db, { embed: fakeEmbed, },);

    expect(summary.removed,).toBeGreaterThan(0,);
    expect(await docFor(id,),).toBeUndefined();
    expect((await counts(doc!.id,)).chunks,).toBe(0,);
    const fts = fixture.sqlite.query("SELECT count(*) AS c FROM rag_chunks_fts WHERE document_id = ?",).get(
      doc!.id,
    ) as {
      c: number;
    };

    expect(fts.c,).toBe(0,);
  });

  test("pages past the batch limit so newer assets are indexed", async () => {
    const ids = [
      await asset("page-1.png",),
      await asset("page-2.png",),
      await asset("page-3.png",),
    ];

    await syncAssetTexts(db, { embed: fakeEmbed, limit: 2, },);

    for (const id of ids) { expect(await docFor(id,),).toBeDefined(); }
  });

  test("unavailable embedder degrades to a lexical document without throwing", async () => {
    const id = await asset("offline.png",);
    const failed = await syncAssetTexts(db, { embed: failingEmbed, },);
    expect(failed.failed,).toBeGreaterThan(0,);

    const summary = await syncAssetTexts(db,);
    const doc = await docFor(id,);
    expect(summary.failed,).toBe(0,);
    expect(doc?.status,).toBe("ready",);
    expect((await counts(doc!.id,)).vectors,).toBe(0,);
    expect((await counts(doc!.id,)).chunks,).toBeGreaterThan(0,);

    const again = await syncAssetTexts(db,);
    expect(again.unchanged,).toBeGreaterThan(0,);
  });
});

describe("asset producer metric counters", () => {
  test("counts each ingested asset document exactly once", async () => {
    await asset("counted.png",);
    resetRagCounters();
    const summary = await syncAssetTexts(db, { embed: fakeEmbed, },);
    const counters = new Map(ragCounterSamples(),);

    expect(summary.indexed,).toBeGreaterThan(0,);
    expect(counters.get("loop_lore_rag_documents_ingested_total",),).toBe(summary.indexed,);
    expect(counters.get("loop_lore_rag_chunks_stored_total",),).toBeGreaterThan(0,);
  });
});
