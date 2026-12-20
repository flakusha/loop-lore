/**
 * Production RAG mount wiring.
 *
 * contentSurface must hand the real embed provider to the RAG routes: with no
 * embed hook the upload route stores documents lexical-only, so retrieval has
 * no vectors to match and never embeds the query either. A stub embeddings
 * server keeps the assertion on the actual production wiring (no module
 * mocking) without touching a live provider.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { AsyncStore, } from "../../async/store";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { contentSurface, } from "./content-surface";

function stubAsyncStore(): AsyncStore {
  return {
    track() {},
    progress() {},
    complete() {},
    fail() {},
    config: { maxInlineBytes: 65536, defaultTtlMs: 24 * 60 * 60 * 1000, queueLimit: 10_000, },
    async flush() {},
    async read() {
      return null;
    },

    destroy() {},
  };
}

/** Unit vector returned by the stub provider (normalisation keeps it). */
const EMBEDDING = [0.6, 0.8,];
let embedCalls = 0;

const embedServer = Bun.serve({
  port: 0,
  fetch(req,) {
    if (new URL(req.url,).pathname === "/v1/embeddings") {
      embedCalls += 1;
      return Response.json({ data: [{ embedding: EMBEDDING, },], },);
    }

    return new Response("not found", { status: 404, },);
  },
},);

const ORIGINAL_ENV = {
  EMBEDDINGS_API: process.env.EMBEDDINGS_API,
  EMBEDDINGS_BASE_URL: process.env.EMBEDDINGS_BASE_URL,
};

function restoreEnv(): void {
  for (const [key, value,] of Object.entries(ORIGINAL_ENV,)) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }
}

let db: Kysely<DB>;
let ownerId: string;
let worldId: string;

function createContentApp(): Elysia {
  return new Elysia({ name: "test-content", },)
    .derive(() => ({ userId: ownerId, userRole: "admin", }))
    .use(contentSurface({ database: db, config: {} as never, asyncStore: stubAsyncStore(), },),) as unknown as Elysia;
}

function send(app: Elysia, path: string, init?: RequestInit,): Promise<Response> {
  return app.handle(new Request(`http://localhost${path}`, init,),);
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  // EMBEDDINGS_API=openai is the llama.cpp/llama-swap transport: a plain
  // POST /v1/embeddings the stub can answer.
  process.env.EMBEDDINGS_API = "openai";
  process.env.EMBEDDINGS_BASE_URL = `http://127.0.0.1:${embedServer.port}`;
},);

afterAll(async () => {
  restoreEnv();
  embedServer.stop(true,);
  await db.destroy();
},);

beforeEach(async () => {
  embedCalls = 0;
  for (const table of ["rag_chunk_embeddings", "rag_chunks", "rag_documents", "worlds", "users",] as const) {
    await db.deleteFrom(table,).execute();
  }

  ownerId = uid();
  await insertUsers(db, ownerId, "Owner", { id: ownerId, },);
  worldId = `world-${crypto.randomUUID()}`;
  await insertWorlds(db, ownerId, "World", { id: worldId, visibility: WorldVisibility.Private, },);
},);

describe("content surface RAG mount", () => {
  test("HTTP upload stores an embedding and retrieval embeds the query", async () => {
    const app = createContentApp();
    const upload = await send(app, "/api/v1/rag/documents", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({
        worldId,
        sourceId: "tide-gate",
        title: "Tide Gate",
        text: "The tide gate opens at dusk.",
      },),
    },);

    expect(upload.status,).toBe(201,);
    const uploaded = await upload.json() as { documentId: string; embeddingIds: string[] };
    expect(uploaded.embeddingIds,).toHaveLength(1,);
    expect(embedCalls,).toBe(1,);

    const stored = await db.selectFrom("rag_chunk_embeddings",).select("chunk_id",).execute();
    expect(stored.map((row,) => row.chunk_id),).toEqual(uploaded.embeddingIds,);

    const retrieve = await send(app, `/api/v1/rag/retrieve?q=tide%20gate&worldId=${worldId}`,);
    expect(retrieve.status,).toBe(200,);
    expect(embedCalls,).toBe(2,);

    const retrieved = await retrieve.json() as { chunks: Array<{ documentId: string }> };
    expect(retrieved.chunks.map((chunk,) => chunk.documentId),).toContain(uploaded.documentId,);
  });
});
