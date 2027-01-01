// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { type Kysely, sql, } from "kysely";
import type { Config, } from "../config/schema";
import { RAG_DEFAULTS, RagSection, } from "../config/sections/rag";
import { WorldVisibility, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createRateLimiter, type RateLimiter, } from "../middleware/rate-limit";
import type { EmbedFn, } from "../rag/ingest/types";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { ragRoutes, } from "./rag";

const BASE = "http://localhost";

let db: Kysely<DB>;
let ownerId: string;
let otherId: string;
let worldId: string;
let otherWorldId: string;

function appAs(userId: string | null, embed?: EmbedFn, uploadLimiter?: RateLimiter,): Elysia {
  return new Elysia({ name: "test-rag", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(ragRoutes({
      database: db,
      ...(embed !== undefined ? { embed, } : {}),
      ...(uploadLimiter !== undefined ? { uploadLimiter, } : {}),
    }, "/api",),) as unknown as Elysia;
}

function appWithRagConfig(overrides: Partial<RagSection>,): Elysia {
  return new Elysia({ name: "test-rag-config", },)
    .derive(() => ({ userId: ownerId, userRole: "user", }))
    .use(ragRoutes({
      database: db,
      config: { rag: new RagSection(overrides,), } as unknown as Config,
    }, "/api",),) as unknown as Elysia;
}

function send(app: Elysia, path: string, init?: RequestInit,): Promise<Response> {
  const handle = (app as unknown as { handle: (request: Request,) => Promise<Response> }).handle;
  return handle(new Request(`${BASE}${path}`, init,),);
}

function uploadJson(app: Elysia, body: Record<string, unknown>,): Promise<Response> {
  return send(app, "/api/rag/documents", {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

async function uploadDoc(
  world: string,
  sourceId: string,
  title: string,
  text: string,
): Promise<{ documentId: string }> {
  const response = await uploadJson(appAs(ownerId,), {
    worldId: world,
    sourceId,
    title,
    text,
  },);

  expect(response.status,).toBe(201,);
  return await response.json() as { documentId: string };
}

beforeAll(async () => {
  ({ db, } = await createTestDb());
},);

afterAll(async () => {
  await db.destroy();
},);

beforeEach(async () => {
  for (
    const table of [
      "rag_chunk_embeddings",
      "rag_chunks",
      "rag_documents",
      "chat_owners",
      "chats",
      "world_lore_entries",
      "actor_lore_entries",
      "actors",
      "worlds",
      "users",
    ] as const
  ) {
    await db.deleteFrom(table,).execute();
  }

  ownerId = `owner-${crypto.randomUUID()}`;
  otherId = `other-${crypto.randomUUID()}`;
  await insertUsers(db, ownerId, "Owner", { id: ownerId, },);
  await insertUsers(db, otherId, "Other", { id: otherId, },);
  worldId = `world-${crypto.randomUUID()}`;
  otherWorldId = `world-${crypto.randomUUID()}`;
  await insertWorlds(db, ownerId, "World", { id: worldId, visibility: WorldVisibility.Private, },);
  await insertWorlds(db, ownerId, "Other World", { id: otherWorldId, visibility: WorldVisibility.Private, },);
},);

describe("rag routes", () => {
  test("uploads, reads, and retrieves a world-scoped document", async () => {
    const app = appAs(ownerId,);
    const uploadResponse = await uploadJson(app, {
      worldId,
      sourceId: "drowned-city",
      title: "Drowned City",
      text: "The drowned city lies beneath the tide.",
    },);

    expect(uploadResponse.status,).toBe(201,);
    const uploaded = await uploadResponse.json() as {
      documentId: string;
      status: string;
      chunks: number;
      embeddingIds: string[];
    };

    expect(uploaded.status,).toBe("ingested",);
    expect(uploaded.chunks,).toBe(1,);
    expect(uploaded.embeddingIds,).toEqual([],);

    const readResponse = await send(app, `/api/rag/documents/${uploaded.documentId}`,);
    expect(readResponse.status,).toBe(200,);
    const read = await readResponse.json() as {
      document: { id: string; title?: string; worldId: string; chunkCount: number };
      chunks: Array<{ id: string; content: string; index: number }>;
    };

    expect(read.document.id,).toBe(uploaded.documentId,);
    expect(read.document.title,).toBe("Drowned City",);
    expect(read.document.worldId,).toBe(worldId,);
    expect(read.document.chunkCount,).toBe(1,);
    expect(read.chunks,).toHaveLength(1,);
    expect(read.chunks[0]!.content,).toContain("beneath the tide",);

    const retrieveResponse = await send(app, `/api/rag/retrieve?q=tide&worldId=${worldId}`,);
    expect(retrieveResponse.status,).toBe(200,);
    const retrieved = await retrieveResponse.json() as {
      chunks: Array<{ documentId: string; chunkId: string; title?: string; content: string }>;
    };

    expect(retrieved.chunks,).toHaveLength(1,);
    expect(retrieved.chunks[0]!.documentId,).toBe(uploaded.documentId,);
    expect(retrieved.chunks[0]!.title,).toBe("Drowned City",);
    expect(retrieved.chunks[0]!.content,).toContain("beneath the tide",);

    const noResults = await send(app, `/api/rag/retrieve?q=zzzznothing&worldId=${worldId}`,);
    expect(noResults.status,).toBe(200,);
    expect(await noResults.json(),).toEqual({ chunks: [], meta: { api_version: "1", }, },);
  });

  test("markdown negotiation: document read renders title + chunk text; denied stays JSON 404", async () => {
    const app = appAs(ownerId,);
    const uploaded = await uploadDoc(worldId, "md-neg-doc", "Tidal Notes", "The tidal notes glow at dusk.",);

    const md = await send(app, `/api/rag/documents/${uploaded.documentId}?format=markdown`,);

    expect(md.status,).toBe(200,);
    expect(md.headers.get("content-type",),).toContain("text/markdown",);
    expect(await md.text(),).toBe("# Tidal Notes\n\nThe tidal notes glow at dusk.\n",);

    const denied = await send(appAs(otherId,), `/api/rag/documents/${uploaded.documentId}?format=markdown`,);

    expect(denied.status,).toBe(404,);
    expect(denied.headers.get("content-type",),).toContain("application/json",);
  });

  test("uploads multipart files and keeps unchanged re-uploads idempotent", async () => {
    const app = appAs(ownerId,);
    const form = new FormData();
    form.set("worldId", worldId,);
    form.set("sourceId", "iria",);
    form.set("file", new File(["Iria guards the tide gate.",], "iria.txt", { type: "text/plain", },),);
    const response = await send(app, "/api/rag/documents", { method: "POST", body: form, },);
    expect(response.status,).toBe(201,);
    const uploaded = await response.json() as { documentId: string; chunks: number };
    expect(uploaded.chunks,).toBe(1,);

    const readResponse = await send(app, `/api/rag/documents/${uploaded.documentId}`,);
    const read = await readResponse.json() as { document: { title?: string; sourceKind: string }; chunks: unknown[] };
    expect(read.document.title,).toBe("iria.txt",);
    expect(read.document.sourceKind,).toBe("manual",);
    expect(read.chunks,).toHaveLength(1,);

    const repeat = await uploadJson(app, {
      worldId,
      sourceId: "iria",
      title: "iria.txt",
      text: "Iria guards the tide gate.",
    },);

    expect(repeat.status,).toBe(200,);
    const repeated = await repeat.json() as { documentId: string; status: string; chunks: number };
    expect(repeated.documentId,).toBe(uploaded.documentId,);
    expect(repeated.status,).toBe("unchanged",);
    expect(repeated.chunks,).toBe(1,);
  });

  test("keeps retrieval scoped to the requested world", async () => {
    await uploadDoc(worldId, "drowned-city", "Drowned City", "The drowned city lies beneath the tide.",);
    await uploadDoc(otherWorldId, "secret-city", "Secret City", "Hidden tide secret in another world.",);
    const app = appAs(ownerId,);

    const first = await send(app, `/api/rag/retrieve?q=tide&worldId=${worldId}`,);
    const firstBody = await first.json() as { chunks: Array<{ title?: string }> };
    expect(firstBody.chunks.map((c,) => c.title),).toEqual(["Drowned City",],);

    const second = await send(app, `/api/rag/retrieve?q=tide&worldId=${otherWorldId}`,);
    const secondBody = await second.json() as { chunks: Array<{ title?: string }> };
    expect(secondBody.chunks.map((c,) => c.title),).toEqual(["Secret City",],);
  });

  test("rejects unauthenticated uploads and retrieval", async () => {
    const anon = appAs(null,);
    const upload = await uploadJson(anon, { worldId, text: "alpha", },);
    expect(upload.status,).toBe(401,);
    const retrieve = await send(anon, `/api/rag/retrieve?q=alpha&worldId=${worldId}`,);
    expect(retrieve.status,).toBe(401,);
  });

  test("denies uploads and hides documents from callers without world access", async () => {
    const ownerApp = appAs(ownerId,);
    const uploaded = await uploadDoc(worldId, "private-doc", "Private Doc", "Private tide notes.",);
    const otherApp = appAs(otherId,);

    const upload = await uploadJson(otherApp, { worldId, text: "poison", },);
    expect(upload.status,).toBe(403,);

    const retrieve = await send(otherApp, `/api/rag/retrieve?q=tide&worldId=${worldId}`,);
    expect(retrieve.status,).toBe(404,);

    const read = await send(otherApp, `/api/rag/documents/${uploaded.documentId}`,);
    expect(read.status,).toBe(404,);

    const missing = await send(ownerApp, "/api/rag/documents/ragdoc_missing",);
    expect(missing.status,).toBe(404,);
  });

  test("validates upload bodies, query parameters, and content types", async () => {
    const app = appAs(ownerId,);
    const emptyText = await uploadJson(app, { worldId, text: "   ", },);
    expect(emptyText.status,).toBe(400,);
    const missingWorld = await uploadJson(app, { text: "alpha", },);
    expect(missingWorld.status,).toBe(400,);
    const badJson = await send(app, "/api/rag/documents", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: "{not-json",
    },);

    expect(badJson.status,).toBe(400,);
    const binary = await uploadJson(app, { worldId, text: "bad\0text", },);
    expect(binary.status,).toBe(400,);
    const wrongType = await send(app, "/api/rag/documents", {
      method: "POST",
      headers: { "content-type": "text/plain", },
      body: "plain text",
    },);

    expect(wrongType.status,).toBe(400,);
    const multipartForm = new FormData();
    multipartForm.set("worldId", worldId,);
    const noContent = await send(app, "/api/rag/documents", { method: "POST", body: multipartForm, },);
    expect(noContent.status,).toBe(400,);

    const missingQuery = await send(app, `/api/rag/retrieve?worldId=${worldId}`,);
    expect(missingQuery.status,).toBe(400,);
    const missingWorldRetrieve = await send(app, "/api/rag/retrieve?q=tide",);
    expect(missingWorldRetrieve.status,).toBe(400,);
    const badTopK = await send(app, `/api/rag/retrieve?q=tide&worldId=${worldId}&topK=0`,);
    expect(badTopK.status,).toBe(400,);
  });

  test("returns 500 when retrieval fails", async () => {
    const broken = await createTestDb();
    try {
      await sql`DROP TABLE rag_chunks_fts`.execute(broken.db,);
      const user = `broken-${crypto.randomUUID()}`;
      await insertUsers(broken.db, user, "Broken", { id: user, },);
      const world = `broken-world-${crypto.randomUUID()}`;
      await insertWorlds(broken.db, user, "Broken World", { id: world, visibility: WorldVisibility.Private, },);

      const app = new Elysia({ name: "test-rag-broken", },)
        .derive(() => ({ userId: user, userRole: "user", }))
        .use(ragRoutes({ database: broken.db, }, "/api",),) as unknown as Elysia;

      const response = await send(app, `/api/rag/retrieve?q=tide&worldId=${world}`,);
      expect(response.status,).toBe(500,);
    } finally {
      await destroyTestDb(broken,);
    }
  });

  test("upload size cap follows rag.uploadMaxBytes config", async () => {
    const app = new Elysia({ name: "test-rag-cap", },)
      .derive(() => ({ userId: ownerId, userRole: "user", }))
      .use(ragRoutes({
        database: db,
        config: { rag: { ...RAG_DEFAULTS, uploadMaxBytes: 10, }, } as never,
      }, "/api",),) as unknown as Elysia;

    const response = await uploadJson(app, {
      worldId,
      sourceId: "cap-doc",
      text: "x".repeat(64,),
    },);

    expect(response.status,).toBe(422,);
  });

  test("hides chat-scoped documents from non-participants on GET document", async () => {
    const chatId = `chat-${crypto.randomUUID()}`;
    await db.insertInto("chats",).values({ id: chatId, name: "Chat", created_by: ownerId, world_id: worldId, },)
      .execute();

    await db.insertInto("chat_owners",).values({ chat_id: chatId, user_id: ownerId, },).execute();

    const ownerApp = appAs(ownerId,);
    const upload = await uploadJson(ownerApp, {
      chatId,
      sourceId: "chat-doc",
      title: "Chat Doc",
      text: "Chat tide notes.",
    },);

    expect(upload.status,).toBe(201,);
    const uploaded = await upload.json() as { documentId: string };

    const mine = await send(ownerApp, `/api/rag/documents/${uploaded.documentId}`,);
    expect(mine.status,).toBe(200,);

    const otherApp = appAs(otherId,);
    const theirs = await send(otherApp, `/api/rag/documents/${uploaded.documentId}`,);
    expect(theirs.status,).toBe(404,);
  });

  test("stores embeddings and embeds the retrieval query when an embedder is configured", async () => {
    const embedded: string[] = [];
    const embed: EmbedFn = async (text,) => {
      embedded.push(text,);
      return new Float32Array([1, 0,],);
    };

    const app = appAs(ownerId, embed,);
    const response = await uploadJson(app, {
      worldId,
      sourceId: "tide-vector",
      title: "Tide Vector",
      text: "The tide gate opens at dusk.",
    },);

    expect(response.status,).toBe(201,);
    const uploaded = await response.json() as { documentId: string; embeddingIds: string[] };
    expect(uploaded.embeddingIds,).toHaveLength(1,);
    const stored = await db.selectFrom("rag_chunk_embeddings",).select("chunk_id",).execute();
    expect(stored.map((row,) => row.chunk_id),).toEqual(uploaded.embeddingIds,);

    embedded.length = 0;
    const retrieved = await send(app, `/api/rag/retrieve?q=tide%20gate&worldId=${worldId}`,);
    expect(retrieved.status,).toBe(200,);
    expect(embedded,).toEqual(["tide gate",],);

    const body = await retrieved.json() as { chunks: Array<{ documentId: string }> };
    expect(body.chunks.map((chunk,) => chunk.documentId),).toContain(uploaded.documentId,);
  });

  test("scopes chat sourceIds so identical filenames in different chats do not collide", async () => {
    const chatIds = await Promise.all(["a", "b",].map(async (label,) => {
      const chatId = `chat-${label}-${crypto.randomUUID()}`;
      await db.insertInto("chats",).values({
        id: chatId,
        name: `Chat ${label}`,
        created_by: ownerId,
        world_id: worldId,
      },).execute();

      await db.insertInto("chat_owners",).values({ chat_id: chatId, user_id: ownerId, },).execute();
      return chatId;
    },),);

    const app = appAs(ownerId,);
    const uploads = await Promise.all(chatIds.map(async (chatId,) => {
      const response = await uploadJson(app, { chatId, sourceId: "notes.txt", title: "Notes", text: "Tide notes.", },);
      expect(response.status,).toBe(201,);
      return await response.json() as { documentId: string };
    },),);

    expect(uploads[0]!.documentId,).not.toBe(uploads[1]!.documentId,);
    const rows = await db.selectFrom("rag_documents",).select("source_id",).execute();
    expect(rows.map((row,) => row.source_id).sort(),).toEqual(chatIds.map((chatId,) => `${chatId}:notes.txt`).sort(),);
  });

  test("rejects the 11th upload in a minute per user with 429 and Retry-After", async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 10, },);
    try {
      const app = appAs(ownerId, undefined, limiter,);
      for (let i = 0; i < 10; i++) {
        const response = await uploadJson(app, { worldId, sourceId: `bulk-${i}`, text: `Bulk doc ${i}.`, },);
        expect(response.status,).toBe(201,);
      }

      const blocked = await uploadJson(app, { worldId, sourceId: "bulk-10", text: "One too many.", },);
      expect(blocked.status,).toBe(429,);
      expect(Number(blocked.headers.get("Retry-After",),),).toBeGreaterThan(0,);
      const otherWorld = `world-other-${crypto.randomUUID()}`;
      await insertWorlds(db, otherId, "Other Owned", { id: otherWorld, visibility: WorldVisibility.Private, },);
      const other = await uploadJson(appAs(otherId, undefined, limiter,), {
        worldId: otherWorld,
        sourceId: "other-doc",
        text: "Other user doc.",
      },);

      expect(other.status,).toBe(201,);
    } finally {
      limiter.destroy();
    }
  });

  test("configured rag.uploadPerMin caps uploads without an explicit limiter", async () => {
    const app = appWithRagConfig({ uploadPerMin: 2, },);
    expect((await uploadJson(app, { worldId, sourceId: "cfg-bulk-0", text: "Bulk zero.", },)).status,).toBe(201,);
    expect((await uploadJson(app, { worldId, sourceId: "cfg-bulk-1", text: "Bulk one.", },)).status,).toBe(201,);
    const blocked = await uploadJson(app, { worldId, sourceId: "cfg-bulk-2", text: "Bulk two.", },);
    expect(blocked.status,).toBe(429,);
    expect(blocked.headers.get("x-ratelimit-limit",),).toBe("2",);
  });

  test("configured rag.maxChunksPerDoc rejects oversize uploads with 422", async () => {
    const app = appWithRagConfig({ maxChunksPerDoc: 1, },);
    const response = await uploadJson(app, { worldId, sourceId: "cfg-chunks", text: "word ".repeat(5000,), },);
    expect(response.status,).toBe(422,);
  });

  test("configured rag.queryPerMin caps queries without an explicit limiter", async () => {
    await uploadDoc(worldId, "cfg-query", "Config Query", "drowned city tide tables",);
    const app = appWithRagConfig({ queryPerMin: 1, },);
    const body = { query: "drowned city", scope: { worldId, }, };
    const first = await send(app, "/api/rag/query", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },);

    expect(first.status,).toBe(200,);
    const blocked = await send(app, "/api/rag/query", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },);

    expect(blocked.status,).toBe(429,);
    expect(blocked.headers.get("x-ratelimit-limit",),).toBe("1",);
  });

  test("stamps uploadedBy over any client-supplied meta value", async () => {
    const app = appAs(ownerId,);
    const response = await uploadJson(app, {
      worldId,
      sourceId: "meta-forge",
      text: "tide notes",
      meta: { uploadedBy: otherId, tag: "keep", },
    },);

    expect(response.status,).toBe(201,);
    const uploaded = await response.json() as { documentId: string };
    const row = await db
      .selectFrom("rag_documents",)
      .select("meta_json",)
      .where("id", "=", uploaded.documentId,)
      .executeTakeFirstOrThrow();

    const meta = JSON.parse(row.meta_json,) as Record<string, unknown>;

    expect(meta.uploadedBy,).toBe(ownerId,);
    expect(meta.tag,).toBe("keep",);
  });
});

describe("rag route PDF upload (F5b)", () => {
  function appWithExtractor(extractPdf: (bytes: Uint8Array,) => Promise<string>,): Elysia {
    return new Elysia({ name: "test-rag-pdf", },)
      .derive(() => ({ userId: ownerId, userRole: "user", }))
      .use(ragRoutes({ database: db, extractPdf, }, "/api",),) as unknown as Elysia;
  }

  function uploadFile(app: Elysia, file: File,): Promise<Response> {
    const form = new FormData();
    form.set("worldId", worldId,);
    form.set("file", file,);
    return send(app, "/api/rag/documents", { method: "POST", body: form, },);
  }

  const pdfBytes = new TextEncoder().encode("%PDF-1.4 fake body",);

  test("PDF upload extracts text via the injected extractor and ingests chunks", async () => {
    const app = appWithExtractor(async () => "extracted drowned city chronicle ".repeat(10,));
    const response = await uploadFile(app, new File([pdfBytes,], "chronicle.pdf", { type: "application/pdf", },),);
    expect(response.status,).toBe(201,);
    const uploaded = await response.json() as { documentId: string; status: string };
    expect(uploaded.status,).toBe("ingested",);

    const readResponse = await send(app, `/api/rag/documents/${uploaded.documentId}`,);
    expect(readResponse.status,).toBe(200,);
    const read = await readResponse.json() as { chunks: Array<{ content: string }> };
    expect(read.chunks.map((c,) => c.content).join("\n",),).toContain("extracted drowned city chronicle",);
  });

  test("extractor loud rejection surfaces as 422 with its reason", async () => {
    const { RagExtractError: ExtractError, } = await import("../rag/ingest/extract");
    const app = appWithExtractor(async () => {
      throw new ExtractError("PDF contains no extractable text and OCR yielded nothing",);
    },);

    const response = await uploadFile(app, new File([pdfBytes,], "blank.pdf", { type: "application/pdf", },),);
    expect(response.status,).toBe(422,);
    expect(await response.text(),).toContain("no extractable text",);
  });

  test("PDF bytes declared text/plain are rejected as MIME mismatch before extraction", async () => {
    let calls = 0;
    const app = appWithExtractor(async () => {
      calls += 1;
      return "should not run";
    },);

    const response = await uploadFile(app, new File([pdfBytes,], "fake.txt", { type: "text/plain", },),);
    expect(response.status,).toBe(422,);
    expect(calls,).toBe(0,);
  });

  test("text bytes declared application/pdf are rejected as MIME mismatch", async () => {
    const app = appWithExtractor(async () => "unused");
    const response = await uploadFile(
      app,
      new File(["just text",], "fake.pdf", { type: "application/pdf", },),
    );

    expect(response.status,).toBe(422,);
  });

  test("non-PDF binary uploads are loud-rejected (PDF-only v1)", async () => {
    const app = appWithExtractor(async () => "unused");
    const response = await uploadFile(
      app,
      new File([new Uint8Array([0x00, 0x9f, 0x00, 0x01,],),], "data.bin", { type: "application/octet-stream", },),
    );

    expect(response.status,).toBe(422,);
  });

  test("plain text file uploads still ingest through the text path", async () => {
    const app = appWithExtractor(async () => "unused");
    const response = await uploadFile(
      app,
      new File(["the tide comes in over the drowned city gates",], "notes.txt", { type: "text/plain", },),
    );

    expect(response.status,).toBe(201,);
  });

  test("PDF uploads over the 10 MiB binary cap are rejected before extraction", async () => {
    const app = appWithExtractor(async () => "unused");
    const big = new Uint8Array(10 * 1024 * 1024 + 1,);
    big.set(pdfBytes,);
    const response = await uploadFile(app, new File([big,], "huge.pdf", { type: "application/pdf", },),);
    expect(response.status,).toBe(422,);
  });
});

describe("rag query API (F6)", () => {
  function queryJson(app: Elysia, body: Record<string, unknown>,): Promise<Response> {
    return send(app, "/api/rag/query", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },);
  }

  function appWithLimiter(maxRequests: number,): { app: Elysia; destroy: () => void } {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests, },);
    const app = new Elysia({ name: "test-rag-f6-limited", },)
      .derive(() => ({ userId: ownerId, userRole: "user", }))
      .use(ragRoutes({ database: db, queryLimiter: limiter, }, "/api",),) as unknown as Elysia;

    return { app, destroy: () => limiter.destroy(), };
  }

  test("POST /query returns scoped chunks for the owning user", async () => {
    const { documentId, } = await uploadDoc(worldId, "f6-city", "F6 City", "The drowned city lies beneath the tide.",);
    const response = await queryJson(appAs(ownerId,), {
      query: "drowned city",
      scope: { worldId, },
    },);

    expect(response.status,).toBe(200,);
    const body = await response.json() as { chunks: Array<{ documentId: string; content: string }> };
    expect(body.chunks.length,).toBeGreaterThan(0,);
    expect(body.chunks[0]?.documentId,).toBe(documentId,);
    expect(body.chunks[0]?.content,).toContain("drowned city",);
  });

  test("POST /query denies another user access to a private world scope", async () => {
    await uploadDoc(worldId, "f6-secret", "Secret", "hidden tide charts of the drowned city",);
    const response = await queryJson(appAs(otherId,), {
      query: "drowned city",
      scope: { worldId, },
    },);

    expect(response.status,).not.toBe(200,);
    expect(await response.text(),).not.toContain("hidden tide charts",);
  });

  test("POST /query validation: query required, topK positive, scope required", async () => {
    const app = appAs(ownerId,);
    expect((await queryJson(app, { scope: { worldId, }, },)).status,).toBe(400,);
    expect((await queryJson(app, { query: "x", topK: 0, scope: { worldId, }, },)).status,).toBe(400,);
    expect((await queryJson(app, { query: "x", },)).status,).toBe(400,);
  });

  test("POST /query unauthenticated is rejected", async () => {
    const response = await queryJson(appAs(null,), { query: "x", scope: { worldId, }, },);
    expect(response.status,).toBe(401,);
  });

  test("query limiter returns 429 with Retry-After past the per-user budget", async () => {
    await uploadDoc(worldId, "f6-limited", "Limited", "drowned city tide tables",);
    const { app, destroy, } = appWithLimiter(2,);
    try {
      const body = { query: "drowned city", scope: { worldId, }, };
      expect((await queryJson(app, body,)).status,).toBe(200,);
      expect((await queryJson(app, body,)).status,).toBe(200,);
      const blocked = await queryJson(app, body,);
      expect(blocked.status,).toBe(429,);
      expect(blocked.headers.get("retry-after",),).not.toBeNull();
      expect(blocked.headers.get("x-ratelimit-limit",),).toBe("2",);
    } finally {
      destroy();
    }
  });

  test("POST /query/stream emits SSE results then done", async () => {
    await uploadDoc(worldId, "f6-stream", "Stream", "the tide comes in over the drowned city",);
    const response = await send(appAs(ownerId,), "/api/rag/query/stream", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ query: "drowned city", scope: { worldId, }, },),
    },);

    expect(response.status,).toBe(200,);
    expect(response.headers.get("content-type",),).toContain("text/event-stream",);
    const text = await response.text();
    expect(text,).toContain("event: results",);
    expect(text,).toContain("drowned city",);
    expect(text,).toContain("event: done",);
  });

  test("GET /documents returns metadata-only scope-filtered page without chunk text", async () => {
    const first = await uploadDoc(worldId, "f6-list-a", "List A", "alpha tide marker words",);
    await uploadDoc(worldId, "f6-list-b", "List B", "beta tide marker words",);
    await uploadDoc(otherWorldId, "f6-list-other", "Other", "gamma tide marker words",);

    const response = await send(appAs(ownerId,), `/api/rag/documents?worldId=${worldId}&page=1&pageSize=1`,);
    expect(response.status,).toBe(200,);
    const body = await response.json() as {
      data: Array<Record<string, unknown>>;
      pagination: { total: number; page: number; pageSize: number };
    };

    expect(body.pagination.total,).toBe(2,);
    expect(body.pagination.pageSize,).toBe(1,);
    expect(body.data.length,).toBe(1,);
    expect(body.data[0]?.id,).toBeTypeOf("string",);
    expect(JSON.stringify(body.data,),).not.toContain("alpha tide marker",);
    expect(JSON.stringify(body.data,),).not.toContain("beta tide marker",);
    expect(JSON.stringify(body.data,),).not.toContain("gamma tide marker",);
    expect(first.documentId,).toBeTypeOf("string",);

    const otherResponse = await send(appAs(ownerId,), `/api/rag/documents?worldId=${otherWorldId}`,);
    const otherBody = await otherResponse.json() as {
      data: Array<{ sourceId: string }>;
      pagination: { total: number };
    };

    expect(otherBody.pagination.total,).toBe(1,);
    expect(otherBody.data[0]?.sourceId ?? "",).toContain("f6-list-other",);
  });

  test("GET /documents denies list access to a private world the caller cannot access", async () => {
    await uploadDoc(worldId, "f6-list-secret", "Secret", "hidden tide charts",);
    const response = await send(appAs(otherId,), `/api/rag/documents?worldId=${worldId}`,);
    expect(response.status,).not.toBe(200,);
  });

  test("GET /documents world list hides chat-scoped and other-user private docs", async () => {
    await uploadDoc(worldId, "f6-list-world", "World Doc", "world visible tide words",);
    const now = Math.floor(Date.now() / 1000,);
    await db.insertInto("rag_documents",).values({
      id: `ragdoc-${crypto.randomUUID()}`,
      source_kind: "manual",
      source_id: "f6-list-chat",
      content_hash: "h",
      status: "ready",
      title: "Chat Secret",
      scope_world_id: worldId,
      scope_chat_id: "chat-secret",
      created_at: now,
      updated_at: now,
    },).execute();

    await db.insertInto("rag_documents",).values({
      id: `ragdoc-${crypto.randomUUID()}`,
      source_kind: "asset_text",
      source_id: "f6-list-foreign",
      content_hash: "h",
      status: "ready",
      title: "Foreign Asset",
      scope_world_id: worldId,
      scope_user_id: otherId,
      created_at: now,
      updated_at: now,
    },).execute();

    const response = await send(appAs(ownerId,), `/api/rag/documents?worldId=${worldId}`,);
    expect(response.status,).toBe(200,);
    const body = await response.json() as {
      data: Array<{ sourceId: string }>;
      pagination: { total: number };
    };

    expect(body.pagination.total,).toBe(1,);
    expect(body.data.map((row,) => row.sourceId),).not.toContain("f6-list-chat",);
    expect(JSON.stringify(body.data,),).not.toContain("Chat Secret",);
    expect(JSON.stringify(body.data,),).not.toContain("Foreign Asset",);
  });

  async function seedDetailDoc(opts: {
    scope_user_id?: string;
    visibility?: "public" | "private";
  } = {},): Promise<string> {
    const docId = `ragdoc-${crypto.randomUUID()}`;
    const now = Date.now();
    await db.insertInto("rag_documents",).values({
      id: docId,
      source_kind: "manual",
      source_id: `detail-${docId}`,
      content_hash: "h",
      status: "ready",
      scope_user_id: opts.scope_user_id ?? null,
      visibility: opts.visibility ?? "private",
      created_at: now,
      updated_at: now,
    },).execute();

    await db.insertInto("rag_chunks",).values({
      id: `ragchunk-${crypto.randomUUID()}`,
      document_id: docId,
      chunk_index: 0,
      content: "detail tide marker",
      content_hash: "h",
      token_estimate: 3,
      created_at: now,
    },).execute();

    return docId;
  }

  test("GET /documents/:id returns chunks for a user-scoped doc owner, 404 for strangers", async () => {
    const docId = await seedDetailDoc({ scope_user_id: ownerId, },);
    expect((await send(appAs(otherId,), `/api/rag/documents/${docId}`,)).status,).toBe(404,);

    const response = await send(appAs(ownerId,), `/api/rag/documents/${docId}`,);
    expect(response.status,).toBe(200,);
    const body = await response.json() as { chunks: Array<{ content: string }> };
    expect(body.chunks.some((chunk,) => chunk.content === "detail tide marker"),).toBe(true,);
  });

  test("GET /documents/:id allows scope-less public docs and denies private ones", async () => {
    const publicId = await seedDetailDoc({ visibility: "public", },);
    const privateId = await seedDetailDoc();
    expect((await send(appAs(otherId,), `/api/rag/documents/${publicId}`,)).status,).toBe(200,);
    expect((await send(appAs(otherId,), `/api/rag/documents/${privateId}`,)).status,).toBe(404,);
  });

  test("GET /documents/:id hides another user's private world doc from other world members", async () => {
    await db.updateTable("worlds",)
      .set({ visibility: WorldVisibility.Public, },)
      .where("id", "=", worldId,)
      .execute();

    const now = Date.now();

    async function seedWorldDoc(
      scopeUserId: string,
      visibility: "private" | "public",
    ): Promise<string> {
      const docId = `ragdoc-${crypto.randomUUID()}`;
      await db.insertInto("rag_documents",).values({
        id: docId,
        source_kind: "asset_text",
        source_id: `detail-world-${docId}`,
        content_hash: "h",
        status: "ready",
        title: "World Tagged Doc",
        scope_world_id: worldId,
        scope_user_id: scopeUserId,
        visibility,
        created_at: now,
        updated_at: now,
      },).execute();

      await db.insertInto("rag_chunks",).values({
        id: `ragchunk-${crypto.randomUUID()}`,
        document_id: docId,
        chunk_index: 0,
        content: "world private tide marker",
        content_hash: "h",
        token_estimate: 4,
        created_at: now,
      },).execute();

      return docId;
    }

    const privateDocId = await seedWorldDoc(otherId, "private",);
    expect((await send(appAs(ownerId,), `/api/rag/documents/${privateDocId}`,)).status,).toBe(404,);

    const allowed = await send(appAs(otherId,), `/api/rag/documents/${privateDocId}`,);
    expect(allowed.status,).toBe(200,);
    const body = await allowed.json() as { chunks: Array<{ content: string }> };
    expect(body.chunks.some((chunk,) => chunk.content === "world private tide marker"),).toBe(true,);

    const publicDocId = await seedWorldDoc(otherId, "public",);
    expect((await send(appAs(ownerId,), `/api/rag/documents/${publicDocId}`,)).status,).toBe(200,);
  });

  test("GET /config exposes surface defaults and the query budget", async () => {
    const response = await send(appAs(ownerId,), "/api/rag/config",);
    expect(response.status,).toBe(200,);
    const body = await response.json() as {
      topK: { default: number; max: number };
      queryRateLimit: { windowMs: number; maxRequests: number };
    };

    expect(body.topK.default,).toBe(RAG_DEFAULTS.topK,);
    expect(body.queryRateLimit.maxRequests,).toBe(RAG_DEFAULTS.queryPerMin,);
  });

  test("GET /config reports the injected query limiter budget", async () => {
    const { app, destroy, } = appWithLimiter(9,);
    try {
      const response = await send(app, "/api/rag/config",);
      expect(response.status,).toBe(200,);
      const body = await response.json() as {
        queryRateLimit: { windowMs: number; maxRequests: number };
      };

      expect(body.queryRateLimit.maxRequests,).toBe(9,);
      expect(body.queryRateLimit.windowMs,).toBe(60_000,);
    } finally {
      destroy();
    }
  });

  test("query knobs and /config follow rag config overrides", async () => {
    await uploadDoc(worldId, "f6-cfg-city", "Cfg City", "The drowned city lies beneath the tide.",);
    const app = new Elysia({ name: "test-rag-cfg", },)
      .derive(() => ({ userId: ownerId, userRole: "user", }))
      .use(ragRoutes({
        database: db,
        config: { rag: { ...RAG_DEFAULTS, topK: 3, queryPerMin: 7, minScore: 0.99, }, } as never,
      }, "/api",),) as unknown as Elysia;

    const cfg = await send(app, "/api/rag/config",);
    expect(cfg.status,).toBe(200,);
    const cfgBody = await cfg.json() as { topK: { default: number }; queryRateLimit: { maxRequests: number } };
    expect(cfgBody.topK.default,).toBe(3,);
    expect(cfgBody.queryRateLimit.maxRequests,).toBe(7,);

    const response = await queryJson(app, { query: "drowned city", scope: { worldId, }, },);
    expect(response.status,).toBe(200,);
    const body = await response.json() as { chunks: unknown[] };
    expect(body.chunks,).toEqual([],);
  });

  test("GET /history is ephemeral-empty and queries persist no rows or query text", async () => {
    await uploadDoc(worldId, "f6-history", "History", "drowned city tide history fixture",);
    const before = await db.selectFrom("rag_documents",).select((eb,) => eb.fn.countAll<number>().as("count",))
      .executeTakeFirst();

    const app = appAs(ownerId,);
    const queryResponse = await queryJson(app, { query: "secret tide phrase", scope: { worldId, }, },);
    expect(queryResponse.status,).toBe(200,);

    const historyResponse = await send(app, "/api/rag/history",);
    expect(historyResponse.status,).toBe(200,);
    const historyText = await historyResponse.text();
    expect(historyText,).not.toContain("secret tide phrase",);
    const history = JSON.parse(historyText,) as { items: unknown[] };
    expect(history.items,).toEqual([],);

    const after = await db.selectFrom("rag_documents",).select((eb,) => eb.fn.countAll<number>().as("count",))
      .executeTakeFirst();

    expect(Number(after?.count ?? 0,),).toBe(Number(before?.count ?? 0,),);
  });
});

describe("rag document lifecycle routes (F3)", () => {
  async function seedDocRow(scope: {
    scope_world_id?: string;
    scope_chat_id?: string;
    scope_user_id?: string;
    uploadedBy: string;
  },): Promise<string> {
    const docId = `ragdoc-${crypto.randomUUID()}`;
    await db.insertInto("rag_documents",).values({
      id: docId,
      source_kind: "manual",
      source_id: `seed-${docId}`,
      content_hash: "h",
      status: "ready",
      scope_world_id: scope.scope_world_id ?? null,
      scope_chat_id: scope.scope_chat_id ?? null,
      scope_user_id: scope.scope_user_id ?? null,
      meta_json: JSON.stringify({ uploadedBy: scope.uploadedBy, },),
      created_at: Date.now(),
      updated_at: Date.now(),
    },).execute();

    await db.insertInto("rag_chunks",).values({
      id: `ragchunk-${crypto.randomUUID()}`,
      document_id: docId,
      chunk_index: 0,
      content: "seeded chunk",
      content_hash: "h",
      token_estimate: 1,
      created_at: Date.now(),
    },).execute();

    return docId;
  }

  async function docGone(documentId: string,): Promise<boolean> {
    const doc = await db.selectFrom("rag_documents",).select("id",).where("id", "=", documentId,).executeTakeFirst();
    const chunks = await db.selectFrom("rag_chunks",).select("id",).where("document_id", "=", documentId,).execute();
    return doc === undefined && chunks.length === 0;
  }

  test("world owner deletes a document and its chunks cascade", async () => {
    const { documentId, } = await uploadDoc(worldId, "del-owner", "Tide", "tide wax melts",);
    const res = await send(appAs(ownerId,), `/api/rag/documents/${documentId}`, { method: "DELETE", },);
    expect(res.status,).toBe(204,);
    expect(await docGone(documentId,),).toBe(true,);
  });

  test("stranger delete answers 404 and keeps the document", async () => {
    const { documentId, } = await uploadDoc(worldId, "del-stranger", "Tide", "tide wax melts",);
    const res = await send(appAs(otherId,), `/api/rag/documents/${documentId}`, { method: "DELETE", },);
    expect(res.status,).toBe(404,);
    expect(await docGone(documentId,),).toBe(false,);
  });

  test("client meta cannot spoof uploadedBy for the delete gate", async () => {
    const response = await uploadJson(appAs(ownerId,), {
      worldId,
      sourceId: "del-spoof",
      title: "Tide",
      text: "tide wax melts",
      meta: { uploadedBy: otherId, },
    },);

    expect(response.status,).toBe(201,);
    const { documentId, } = await response.json() as { documentId: string };

    const spoofed = await send(appAs(otherId,), `/api/rag/documents/${documentId}`, { method: "DELETE", },);
    expect(spoofed.status,).toBe(404,);
    expect(await docGone(documentId,),).toBe(false,);

    const res = await send(appAs(ownerId,), `/api/rag/documents/${documentId}`, { method: "DELETE", },);
    expect(res.status,).toBe(204,);
  });

  test("uploader who is not world owner can delete their upload", async () => {
    const docId = await seedDocRow({ scope_world_id: worldId, uploadedBy: otherId, },);
    const res = await send(appAs(otherId,), `/api/rag/documents/${docId}`, { method: "DELETE", },);
    expect(res.status,).toBe(204,);
    expect(await docGone(docId,),).toBe(true,);
  });

  test("user-scoped document deletes only for its owner", async () => {
    const docId = await seedDocRow({ scope_user_id: ownerId, uploadedBy: ownerId, },);
    const denied = await send(appAs(otherId,), `/api/rag/documents/${docId}`, { method: "DELETE", },);
    expect(denied.status,).toBe(404,);
    const res = await send(appAs(ownerId,), `/api/rag/documents/${docId}`, { method: "DELETE", },);
    expect(res.status,).toBe(204,);
    expect(await docGone(docId,),).toBe(true,);
  });

  test("reindex rewrites stale embeddings for the owner, 404 for strangers", async () => {
    const { documentId, } = await uploadDoc(worldId, "reindex-doc", "Tide", "tide wax text",);
    const chunk = await db.selectFrom("rag_chunks",).select("id",).where("document_id", "=", documentId,)
      .executeTakeFirst();

    expect(chunk,).toBeDefined();
    await db.insertInto("rag_chunk_embeddings",).values({
      chunk_id: chunk!.id,
      model: "old-model",
      dimensions: 3,
      vector_blob: new Uint8Array([1, 0, 0,],),
      created_at: Math.floor(Date.now() / 1000,),
    },).execute();

    const embed: EmbedFn = async () => new Float32Array([1, 0, 0,],);
    const appWithEmbed = (userId: string,) =>
      new Elysia({ name: "test-rag-reindex", },)
        .derive(() => ({ userId, userRole: "user", }))
        .use(ragRoutes({ database: db, embed, }, "/api",),) as unknown as Elysia;

    const denied = await send(appWithEmbed(otherId,), `/api/rag/documents/${documentId}/reindex`, { method: "POST", },);
    expect(denied.status,).toBe(404,);

    const res = await send(appWithEmbed(ownerId,), `/api/rag/documents/${documentId}/reindex`, { method: "POST", },);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { documentId: string; chunks: number };
    expect(body.documentId,).toBe(documentId,);
    expect(body.chunks,).toBeGreaterThan(0,);

    const row = await db.selectFrom("rag_chunk_embeddings",).select("model",).where("chunk_id", "=", chunk!.id,)
      .executeTakeFirst();

    expect(row?.model,).not.toBe("old-model",);
  });

  // Director-directed hardening (2026-12-20 residuals): read sharing for
  // chat participants is unchanged, but manage rights are uploader /
  // world owner / admin only — a plain participant gets the 404 envelope.
  test("chat doc manage: participant denied, uploader and world owner allowed", async () => {
    const chatId = crypto.randomUUID();
    const participantId = `participant-${crypto.randomUUID()}`;
    await insertUsers(db, participantId, "Participant", { id: participantId, },);
    await insertChats(db, "Lifecycle Chat", ownerId, { id: chatId, } as never,);
    await insertActors(db, "Lifecycle Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner", },);
    await insertActors(
      db,
      "Lifecycle Participant",
      { id: participantId, user_id: participantId, owner_id: participantId, } as never,
    );

    await insertChatParticipants(db, chatId, participantId, { role_in_chat: "member", },);

    const docId = await seedDocRow({
      scope_chat_id: chatId,
      scope_world_id: worldId,
      scope_user_id: ownerId,
      uploadedBy: ownerId,
    },);

    const denied = await send(appAs(participantId,), `/api/rag/documents/${docId}`, { method: "DELETE", },);
    expect(denied.status,).toBe(404,);
    expect(await docGone(docId,),).toBe(false,);

    const uploaderRes = await send(appAs(ownerId,), `/api/rag/documents/${docId}`, { method: "DELETE", },);
    expect(uploaderRes.status,).toBe(204,);
    expect(await docGone(docId,),).toBe(true,);

    // World owner who is not the uploader can still manage a chat doc.
    const docId2 = await seedDocRow({
      scope_chat_id: chatId,
      scope_world_id: worldId,
      scope_user_id: otherId,
      uploadedBy: otherId,
    },);

    const ownerRes = await send(appAs(ownerId,), `/api/rag/documents/${docId2}`, { method: "DELETE", },);
    expect(ownerRes.status,).toBe(204,);
    expect(await docGone(docId2,),).toBe(true,);
  });
});
