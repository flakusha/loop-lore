// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for `src/memory/embeddings.ts`.
 *
 * The embedding provider is exercised against a local fake Ollama server
 * (Bun.serve on an ephemeral port) selected via OLLAMA_BASE_URL — no module
 * mocking, no external services. Storage helpers run against a real
 * in-memory SQLite DB with the migrated schema.
 *
 * Covers: embedText (ollama default, openai transport via EMBEDDINGS_API,
 * OLLAMA_EMBED_MODEL override, provider damage), rankBySimilarity (math, topK,
 * minScore, damage), storeEmbedding upsert, deleteEmbedding, getStoredVectors
 * (batch fetch, empty input, truncated blobs), and the full semanticRecall
 * pipeline incl. the optional rerank stage (reorder, fail-open, disabled).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import { createMemoryProviders, } from "../search/providers/memories";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActorMemories, insertActors, } from "../test-utils/insert-helpers";
import {
  deleteEmbedding,
  embedText,
  getStoredVectors,
  logRecallTruncation,
  rankBySimilarity,
  SEMANTIC_RECALL_CAP,
  type SemanticMatch,
  semanticRecall,
  storeEmbedding,
} from "./embeddings";

describe("logRecallTruncation", () => {
  const entries: Array<{ message: string | Record<string, unknown>; meta?: Record<string, unknown> }> = [];
  let prevRoot: ReturnType<typeof getLogger>;
  let probeLogger: ReturnType<typeof createLogger>;

  beforeEach(() => {
    entries.length = 0;
    prevRoot = getLogger();
    probeLogger = createLogger({ level: "warn", console: false, },);
    probeLogger.addTransport({
      name: "probe",
      async write(entry,) {
        entries.push(entry,);
      },
      async flush() {},
    },);

    setGlobalLogger(probeLogger,);
  },);

  afterEach(() => {
    setGlobalLogger(prevRoot,);
  },);

  test("stays silent when candidates fit under the cap", async () => {
    logRecallTruncation({ candidatesArrived: 10, candidatesKept: 10, topKArrived: 20, topKKept: 10, },);
    await probeLogger.flush();
    expect(entries,).toHaveLength(0,);
  });

  test("warns once with arrival/keep counts and the cap", async () => {
    logRecallTruncation({
      candidatesArrived: SEMANTIC_RECALL_CAP + 6,
      candidatesKept: SEMANTIC_RECALL_CAP,
      topKArrived: 100,
      topKKept: 64,
    },);

    await probeLogger.flush();
    expect(entries,).toHaveLength(1,);
    expect(String(entries[0]?.message,),).toContain("fetch order",);
    expect(entries[0]?.meta,).toEqual(expect.objectContaining({
      candidatesArrived: SEMANTIC_RECALL_CAP + 6,
      candidatesKept: SEMANTIC_RECALL_CAP,
      cap: SEMANTIC_RECALL_CAP,
      topKArrived: 100,
      topKKept: 64,
    },),);
  });
});

/**
 * 024 added a real FK from `memory_embeddings.memory_id` to
 * `actor_memories.id` with ON DELETE CASCADE, so a stored vector must have a
 * parent memory row. These suites test the storage/recall math, not the FK, so
 * they seed the parents their ids reference.
 */
async function seedEmbeddingParents(db: Kysely<DB>, memoryIds: string[],): Promise<void> {
  if (memoryIds.length === 0) { return; }
  const actorId = await insertActors(db, "Embedding Actor", { id: `emb-actor-${crypto.randomUUID()}`, },);
  for (const id of memoryIds) {
    await db
      .insertInto("actor_memories",)
      .values({ id, actor_id: actorId, content: `memory ${id}`, memory_type: "episodic", },)
      .execute();
  }
}

// ── Fake Ollama server ──────────────────────────────────────────────────────

/** Embedding payload the fake server will serve next (null → 500 error). */
let nextEmbeddings: number[][] | { error: string } | null = null;

/** Last JSON body received by the fake /api/embed endpoint. */
let lastEmbedBody: { model?: string; input?: string[] } | undefined;

/** OpenAI-transport payload served next at /v1/embeddings (null → 500 error). */
let nextOpenAIEmbedding: number[] | null = null;

/** Last JSON body received by the fake /v1/embeddings endpoint. */
let lastOpenAIBody: { model?: string; input?: string } | undefined;

/** Authorization header received by the fake /v1/embeddings endpoint. */
let lastOpenAIAuth: string | null | undefined;

/** Rerank response served next at /rerank (null → 500 error). */
let nextRerank:
  | { results: { index: number; score?: unknown; relevance_score?: unknown }[] }
  | null = null;

/** When set, the fake /api/embed endpoint holds its response until it resolves. */
let embedGate: Promise<void> | undefined;

/** Clear both captured-request bodies (helper keeps tsgo from narrowing the vars). */
function resetEmbedBodies(): void {
  lastEmbedBody = undefined;
  lastOpenAIBody = undefined;
  lastOpenAIAuth = undefined;
}

/** Last JSON body received by the fake /rerank endpoint. */
let lastRerankBody: {
  model?: string;
  query?: string;
  documents?: string[];
  top_n?: number;
} | undefined;

/** How many requests reached the fake /rerank endpoint. */
let rerankHits = 0;

const server = Bun.serve({
  port: 0,
  fetch: async (req,) => {
    const pathname = new URL(req.url,).pathname;
    if (pathname === "/api/embed") {
      lastEmbedBody = await req.json() as { model?: string; input?: string[] };
      if (embedGate) { await embedGate; }
      if (nextEmbeddings === null) {
        return Response.json({ error: "embedding model not loaded", }, { status: 500, },);
      }

      if ("error" in nextEmbeddings) {
        return Response.json(nextEmbeddings, { status: 500, },);
      }

      return Response.json({ embeddings: nextEmbeddings, },);
    }

    if (pathname === "/v1/embeddings") {
      lastOpenAIAuth = req.headers.get("authorization",);
      lastOpenAIBody = await req.json() as { model?: string; input?: string };
      if (nextOpenAIEmbedding === null) {
        return Response.json({ error: "no model loaded", }, { status: 500, },);
      }

      return Response.json({ data: [{ embedding: nextOpenAIEmbedding, },], },);
    }

    if (pathname === "/rerank") {
      rerankHits += 1;
      lastRerankBody = await req.json() as typeof lastRerankBody;
      if (nextRerank === null) {
        return Response.json({ error: "reranker not loaded", }, { status: 500, },);
      }

      return Response.json(nextRerank,);
    }

    return new Response("not found", { status: 404, },);
  },
},);

const ORIGINAL_BASE_URL = process.env.OLLAMA_BASE_URL;

/** Env knobs mutated by these tests, captured before any test runs. */
const ORIGINAL_ENV: Record<string, string | undefined> = {
  EMBEDDINGS_API: process.env.EMBEDDINGS_API,
  EMBEDDINGS_BASE_URL: process.env.EMBEDDINGS_BASE_URL,
  OLLAMA_EMBED_MODEL: process.env.OLLAMA_EMBED_MODEL,
  RERANK_BASE_URL: process.env.RERANK_BASE_URL,
  RERANK_MODEL: process.env.RERANK_MODEL,
  E2E_EMBEDDINGS_KEY: process.env.E2E_EMBEDDINGS_KEY,
  LEMONADE_API_KEY: process.env.LEMONADE_API_KEY,
  BYOK_E2E_API_KEY: process.env.BYOK_E2E_API_KEY,
};

beforeAll(() => {
  createLogger({ level: "error", },);
  process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${server.port}`;
},);

afterAll(() => {
  if (ORIGINAL_BASE_URL === undefined) {
    delete process.env.OLLAMA_BASE_URL;
  } else {
    process.env.OLLAMA_BASE_URL = ORIGINAL_BASE_URL;
  }

  void server.stop(true,);
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(ORIGINAL_ENV,)) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }
},);

// ── embedText ───────────────────────────────────────────────────────────────

describe("embedText", () => {
  test("returns an L2-normalised vector from the provider", async () => {
    nextEmbeddings = [[3, 4,], [0, 0,],];
    const vec = await embedText("normalise me",);
    expect(vec,).toBeInstanceOf(Float32Array,);
    expect(vec.length,).toBe(2,);
    expect(vec[0],).toBeCloseTo(0.6, 5,);
    expect(vec[1],).toBeCloseTo(0.8, 5,);
    // Only the first embedding row is used; the request posts model + input.
    expect(lastEmbedBody?.model,).toBe("nomic-embed-text",);
    expect(lastEmbedBody?.input,).toEqual(["normalise me",],);
  });

  test("zero vector passes through unnormalised (norm 0 guard)", async () => {
    nextEmbeddings = [[0, 0, 0,],];
    const vec = await embedText("zero",);
    expect(Array.from(vec,),).toEqual([0, 0, 0,],);
  });

  test("throws when the provider returns no embeddings", async () => {
    nextEmbeddings = [];
    expect(embedText("empty",),).rejects.toThrow("Embedding provider returned no embeddings.",);
  });

  test("propagates provider errors (HTTP 500)", async () => {
    nextEmbeddings = { error: "model exploded", };
    expect(embedText("boom",),).rejects.toThrow("model exploded",);
  });

  test("openai transport posts to /v1/embeddings with the OLLAMA_EMBED_MODEL value", async () => {
    process.env.EMBEDDINGS_API = "openai";
    process.env.OLLAMA_EMBED_MODEL = "text-embedder-under-test";
    nextOpenAIEmbedding = [3, 4,];
    resetEmbedBodies();
    resetEmbedBodies();

    const vec = await embedText("openai me",);

    // Normalised exactly like the Ollama path.
    expect(vec[0],).toBeCloseTo(0.6, 5,);
    expect(vec[1],).toBeCloseTo(0.8, 5,);
    expect(lastOpenAIBody?.model,).toBe("text-embedder-under-test",);
    expect(lastOpenAIBody?.input,).toBe("openai me",);
    expect(lastEmbedBody,).toBeUndefined(); // ollama route not touched
  });

  test("LEMONADE_API_KEY authorises the loopback openai embeddings transport", async () => {
    process.env.EMBEDDINGS_API = "openai";
    process.env.LEMONADE_API_KEY = "lm-fake-key";
    delete process.env.E2E_EMBEDDINGS_KEY;
    nextOpenAIEmbedding = [3, 4,];
    resetEmbedBodies();

    await embedText("lemonade me",);

    expect(lastOpenAIAuth,).toBe("Bearer lm-fake-key",);
  });

  test("no Authorization header reaches loopback embeddings when no key is set", async () => {
    process.env.EMBEDDINGS_API = "openai";
    delete process.env.E2E_EMBEDDINGS_KEY;
    delete process.env.LEMONADE_API_KEY;
    delete process.env.BYOK_E2E_API_KEY;
    nextOpenAIEmbedding = [3, 4,];
    resetEmbedBodies();

    await embedText("anonymous me",);

    expect(lastOpenAIAuth,).toBeNull();
  });

  test("E2E_EMBEDDINGS_KEY wins over LEMONADE_API_KEY", async () => {
    process.env.EMBEDDINGS_API = "openai";
    process.env.E2E_EMBEDDINGS_KEY = "explicit-key";
    process.env.LEMONADE_API_KEY = "lm-fake-key";
    nextOpenAIEmbedding = [3, 4,];
    resetEmbedBodies();

    await embedText("explicit me",);

    expect(lastOpenAIAuth,).toBe("Bearer explicit-key",);
  });

  test("a user BYOK key is never sent to loopback embeddings", async () => {
    process.env.EMBEDDINGS_API = "openai";
    delete process.env.E2E_EMBEDDINGS_KEY;
    delete process.env.LEMONADE_API_KEY;
    process.env.BYOK_E2E_API_KEY = "byo-secret";
    nextOpenAIEmbedding = [3, 4,];
    resetEmbedBodies();

    await embedText("byo me",);

    expect(lastOpenAIAuth,).toBeNull();
  });

  test("default transport stays on the ollama /api/embed route", async () => {
    delete process.env.EMBEDDINGS_API;
    nextEmbeddings = [[3, 4,],];
    resetEmbedBodies();
    resetEmbedBodies();

    await embedText("ollama me",);

    expect(lastEmbedBody,).toBeDefined();
    expect(lastOpenAIBody,).toBeUndefined();
  });

  test("OLLAMA_EMBED_MODEL overrides the ollama request model", async () => {
    process.env.OLLAMA_EMBED_MODEL = "custom-embedder";
    nextEmbeddings = [[3, 4,],];
    resetEmbedBodies();

    await embedText("model override",);

    expect(lastEmbedBody?.model,).toBe("custom-embedder",);
  });
});

// ── rankBySimilarity ────────────────────────────────────────────────────────

describe("rankBySimilarity", () => {
  const unitA = new Float32Array([0.6, 0.8,],);
  const unitB = new Float32Array([0.8, -0.6,],);
  const unitC = new Float32Array([1, 0,],);

  test("scores candidates by dot product and sorts descending", () => {
    const matches = rankBySimilarity(
      [
        { memoryId: "b", vector: unitB, },
        { memoryId: "a", vector: unitA, },
        { memoryId: "c", vector: unitC, },
      ],
      unitA,
      10,
      0,
    );

    expect(matches.map((m: SemanticMatch,) => m.memoryId),).toEqual(["a", "c", "b",],);
    expect(matches[0]?.score,).toBeCloseTo(1, 5,);
    expect(matches[0]?.cosineScore,).toBeCloseTo(1, 5,);
    expect(matches[1]?.score,).toBeCloseTo(0.6, 5,);
    expect(matches[2]?.score,).toBeCloseTo(0, 5,);
  });

  test("filters below minScore", () => {
    const matches = rankBySimilarity(
      [
        { memoryId: "a", vector: unitA, },
        { memoryId: "b", vector: unitB, },
      ],
      unitA,
      10,
      0.5,
    );

    expect(matches.map((m,) => m.memoryId),).toEqual(["a",],);
  });

  test("topK caps the result list", () => {
    const candidates = ["a", "b", "c",].map((id,) => ({ memoryId: id, vector: unitA, }));
    const matches = rankBySimilarity(candidates, unitA, 2, 0,);
    expect(matches,).toHaveLength(2,);
  });

  test("empty candidate list returns empty matches", () => {
    expect(rankBySimilarity([], unitA, 10, 0,),).toEqual([],);
  });

  test("damaged candidate vectors (dimension mismatch) do not crash — score degrades via ?? 0", () => {
    const truncated = new Float32Array([0.6,],);
    const matches = rankBySimilarity(
      [
        { memoryId: "short", vector: truncated, },
        { memoryId: "full", vector: unitA, },
      ],
      unitA,
      10,
      0,
    );

    expect(matches,).toHaveLength(2,);
    expect(matches[0]?.memoryId,).toBe("full",);
  });

  test("ties keep candidate order (stable sort)", () => {
    const matches = rankBySimilarity(
      [
        { memoryId: "first", vector: unitA, },
        { memoryId: "second", vector: unitA, },
        { memoryId: "third", vector: unitA, },
      ],
      unitA,
      10,
      0,
    );

    expect(matches.map((m,) => m.memoryId),).toEqual(["first", "second", "third",],);
  });
});

// ── Group ACL before ranking ────────────────────────────────────────────────

describe("semanticRecall — group ACL before ranking", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };

  beforeEach(async () => {
    createLogger({ level: "error", },);
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
  },);

  afterEach(() => {
    sqlite.close();
  },);

  test("drops a private memory before ranking so the viewer never recalls it", async () => {
    const actorA = `acl-a-${crypto.randomUUID()}`;
    const actorB = `acl-b-${crypto.randomUUID()}`;
    await insertActors(db, "ACL A", { id: actorA, },);
    await insertActors(db, "ACL B", { id: actorB, },);
    const privateId = await insertActorMemories(db, actorA, "A private secret", {
      privacy: "private",
      scope: "character",
    },);

    const publicId = await insertActorMemories(db, actorA, "A public fact", {
      privacy: "public",
      scope: "character",
    },);

    await storeEmbedding(db, privateId, new Float32Array([0.6, 0.8,],), "m",);
    await storeEmbedding(db, publicId, new Float32Array([0.6, 0.8,],), "m",);
    nextEmbeddings = [[0.6, 0.8,],];

    const acl = { viewerId: actorB, participantIds: [actorA, actorB,], };
    const stored = await getStoredVectors(db, [privateId, publicId,], acl,);
    // rankBySimilarity consumes only vectorMap entries: unauthorized rows never reach it.
    expect(Array.from(stored.keys(),),).toEqual([publicId,],);

    const matches = await semanticRecall(db, [privateId, publicId,], "strong query", 10, 0, acl,);
    expect(matches.map((m,) => m.memoryId),).toEqual([publicId,],);
    expect(matches.some((m,) => m.memoryId === privateId),).toBe(false,);
  });

  test("withholds a blocked shareability memory but still recalls public memories", async () => {
    const actorA = `acl-blocked-a-${crypto.randomUUID()}`;
    const actorB = `acl-blocked-b-${crypto.randomUUID()}`;
    await insertActors(db, "ACL Blocked A", { id: actorA, },);
    await insertActors(db, "ACL Blocked B", { id: actorB, },);
    const withheldId = await insertActorMemories(db, actorA, "A withheld secret", {
      privacy: "secret",
      scope: "character",
      shareability: JSON.stringify({ blockedActorIds: [actorB,], },),
    },);

    const publicId = await insertActorMemories(db, actorA, "A public fact", {
      privacy: "public",
      scope: "character",
    },);

    await storeEmbedding(db, withheldId, new Float32Array([1, 0,],), "m",);
    await storeEmbedding(db, publicId, new Float32Array([1, 0,],), "m",);
    nextEmbeddings = [[1, 0,],];

    const acl = { viewerId: actorB, participantIds: [actorA, actorB,], };
    const stored = await getStoredVectors(db, [withheldId, publicId,], acl,);
    expect(stored.has(withheldId,),).toBe(false,);
    expect(stored.has(publicId,),).toBe(true,);

    const matches = await semanticRecall(db, [withheldId, publicId,], "withheld query", 10, 0, acl,);
    expect(matches.map((m,) => m.memoryId),).toEqual([publicId,],);
  });

  test("truncation warnings count post-ACL candidates", async () => {
    const actorA = `acl-cap-a-${crypto.randomUUID()}`;
    const actorB = `acl-cap-b-${crypto.randomUUID()}`;
    await insertActors(db, "ACL Cap A", { id: actorA, },);
    await insertActors(db, "ACL Cap B", { id: actorB, },);
    const candidateIds: string[] = [];
    for (let i = 0; i < SEMANTIC_RECALL_CAP + 2; i++) {
      const id = await insertActorMemories(db, actorA, `hidden ${i}`, {
        privacy: "private",
        scope: "character",
      },);

      await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
      candidateIds.push(id,);
    }

    const publicId = await insertActorMemories(db, actorA, "visible fact", {
      privacy: "public",
      scope: "character",
    },);

    await storeEmbedding(db, publicId, new Float32Array([1, 0,],), "m",);
    candidateIds.push(publicId,);

    const entries: Array<{ message: string | Record<string, unknown> }> = [];
    const prevRoot = getLogger();
    const root = createLogger({ level: "warn", console: false, },);
    root.addTransport({
      name: "acl-probe",
      async write(entry,) {
        entries.push(entry,);
      },
      async flush() {},
    },);

    setGlobalLogger(root,);
    try {
      nextEmbeddings = [[1, 0,],];
      const acl = { viewerId: actorB, participantIds: [actorA, actorB,], };
      const matches = await semanticRecall(db, candidateIds, "many hidden", 100, 0, acl,);
      await root.flush();
      expect(matches.map((m,) => m.memoryId),).toEqual([publicId,],);
      expect(entries,).toHaveLength(0,);
    } finally {
      setGlobalLogger(prevRoot,);
    }
  });
});

// ── Storage round-trip ──────────────────────────────────────────────────────

describe("embedding storage", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };

  beforeEach(async () => {
    createLogger({ level: "error", },);
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    await seedEmbeddingParents(db, [
      "mem-emb-1",
      "mem-emb-2",
      "mem-emb-3",
      "mem-truncated",
      "mem-empty-blob",
    ],);
  },);

  afterEach(() => {
    sqlite.close();
  },);

  test("stores, reads back, and deletes a vector", async () => {
    const vector = new Float32Array([0.5, -0.25, 2,],);
    await storeEmbedding(db, "mem-emb-1", vector, "test-model",);

    const vectors = await getStoredVectors(db, ["mem-emb-1", "missing",],);
    expect(vectors.size,).toBe(1,);
    const restored = vectors.get("mem-emb-1",);
    expect(restored,).toBeInstanceOf(Float32Array,);
    expect(restored?.length,).toBe(3,);
    expect(restored?.[0],).toBeCloseTo(0.5, 5,);
    expect(restored?.[1],).toBeCloseTo(-0.25, 5,);
    expect(restored?.[2],).toBeCloseTo(2, 5,);

    await deleteEmbedding(db, "mem-emb-1",);
    const remaining = await getStoredVectors(db, ["mem-emb-1",],);
    expect(remaining.size,).toBe(0,);
  });

  test("upserts on the same memory_id instead of duplicating", async () => {
    await storeEmbedding(db, "mem-emb-2", new Float32Array([1, 2, 3, 4,],), "model-a",);
    await storeEmbedding(db, "mem-emb-2", new Float32Array([9, 9,],), "model-b",);

    const rows = await db
      .selectFrom("memory_embeddings",)
      .select(["model", "dimensions",],)
      .where("memory_id", "=", "mem-emb-2",)
      .execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.model,).toBe("model-b",);
    expect(rows[0]?.dimensions,).toBe(2,);

    const vectors = await getStoredVectors(db, ["mem-emb-2",],);
    expect(vectors.get("mem-emb-2",)?.length,).toBe(2,);
    expect(vectors.get("mem-emb-2",)?.[0],).toBeCloseTo(9, 5,);
  });

  test("uses the default model name when omitted", async () => {
    await storeEmbedding(db, "mem-emb-3", new Float32Array([1,],),);
    const row = await db
      .selectFrom("memory_embeddings",)
      .select("model",)
      .where("memory_id", "=", "mem-emb-3",)
      .executeTakeFirst();

    expect(row?.model,).toBe("nomic-embed-text",);
  });

  test("returns an empty map for an empty id list without querying", async () => {
    const vectors = await getStoredVectors(db, [],);
    expect(vectors.size,).toBe(0,);
  });

  test("decodes a truncated blob (byte length not a multiple of 4) by flooring dims", async () => {
    // 6 raw bytes → floor(6 / 4) = 1 float32 (second float is incomplete).
    await db
      .insertInto("memory_embeddings",)
      .values({
        memory_id: "mem-truncated",
        model: "test-model",
        dimensions: 2,
        vector_blob: Buffer.from([0, 0, 128, 63, 255, 255,],),
        created_at: Math.floor(Date.now() / 1000,),
      },)
      .execute();

    const vectors = await getStoredVectors(db, ["mem-truncated",],);
    const vec = vectors.get("mem-truncated",);
    expect(vec?.length,).toBe(1,);
    expect(vec?.[0],).toBeCloseTo(1, 5,); // 0x3f800000 little-endian = 1.0
  });

  test("decodes an empty blob into a zero-length vector", async () => {
    await db
      .insertInto("memory_embeddings",)
      .values({
        memory_id: "mem-empty-blob",
        model: "test-model",
        dimensions: 0,
        vector_blob: Buffer.alloc(0,),
        created_at: Math.floor(Date.now() / 1000,),
      },)
      .execute();

    const vectors = await getStoredVectors(db, ["mem-empty-blob",],);
    expect(vectors.get("mem-empty-blob",)?.length,).toBe(0,);
  });
});

// ── semanticRecall pipeline ─────────────────────────────────────────────────

describe("semanticRecall", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };

  beforeAll(async () => {
    createLogger({ level: "error", },);
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    await insertActors(db, "Rerank Actor", { id: "actor-rerank", },);
    await seedEmbeddingParents(db, ["recall-a", "recall-b", "recall-c", "rerank-1", "rerank-2", "rerank-3",],);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("returns empty matches for an empty candidate list without embedding the query", async () => {
    nextEmbeddings = [[1, 0,],];
    resetEmbedBodies();
    const matches = await semanticRecall(db, [], "unused query",);
    expect(matches,).toEqual([],);
    expect(lastEmbedBody,).toBeUndefined();
  });

  test("ranks stored vectors against the embedded query and applies minScore + topK", async () => {
    // Query embeds to [0.6, 0.8]; candidates: perfect match, partial, orthogonal.
    nextEmbeddings = [[0.6, 0.8,],];
    await storeEmbedding(db, "recall-a", new Float32Array([0.6, 0.8,],), "m",);
    await storeEmbedding(db, "recall-b", new Float32Array([1, 0,],), "m",);
    await storeEmbedding(db, "recall-c", new Float32Array([0.8, -0.6,],), "m",);

    const matches = await semanticRecall(db, ["recall-a", "recall-b", "recall-c",], "find similar", 10, 0.3,);

    expect(matches.map((m,) => m.memoryId),).toEqual(["recall-a", "recall-b",],);
    expect(matches[0]?.score,).toBeCloseTo(1, 4,);
    expect(matches[1]?.score,).toBeCloseTo(0.6, 4,);
  });

  test("topK truncates the ranked list", async () => {
    nextEmbeddings = [[0.6, 0.8,],];
    const matches = await semanticRecall(db, ["recall-a", "recall-b",], "top k", 1, 0,);
    expect(matches,).toHaveLength(1,);
    expect(matches[0]?.memoryId,).toBe("recall-a",);
  });

  test("large candidate sets are capped at SEMANTIC_RECALL_CAP", async () => {
    const ids = Array.from({ length: SEMANTIC_RECALL_CAP + 6, }, (_, i,) => `cap-large-${i}`,);
    await seedEmbeddingParents(db, ids,);
    for (const id of ids) {
      await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
    }

    const vectors = await getStoredVectors(db, ids,);
    expect(vectors.size,).toBe(SEMANTIC_RECALL_CAP,);
    nextEmbeddings = [[1, 0,],];
    const matches = await semanticRecall(db, ids, "cap large", ids.length, 0,);
    expect(matches,).toHaveLength(SEMANTIC_RECALL_CAP,);
  });

  test("small candidate sets below the cap are unchanged", async () => {
    const ids = ["cap-small-0", "cap-small-1", "cap-small-2",];
    await seedEmbeddingParents(db, ids,);
    for (const id of ids) {
      await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
    }

    const vectors = await getStoredVectors(db, ids,);
    expect(vectors.size,).toBe(ids.length,);
    nextEmbeddings = [[1, 0,],];
    const matches = await semanticRecall(db, ids, "cap small", ids.length, 0,);
    expect(matches.map((m,) => m.memoryId).sort(),).toEqual([...ids,].sort(),);
  });

  test("logs truncation counts for a capped recall and stays silent below the cap", async () => {
    const entries: Array<{
      message: string | Record<string, unknown>;
      module?: string;
      meta?: Record<string, unknown>;
    }> = [];

    const prevRoot = getLogger();
    const root = createLogger({ level: "warn", console: false, },);
    root.addTransport({
      name: "probe",
      async write(entry,) {
        entries.push(entry,);
      },
      async flush() {},
    },);

    setGlobalLogger(root,);

    try {
      const largeIds = Array.from({ length: SEMANTIC_RECALL_CAP + 6, }, (_, i,) => `cap-log-large-${i}`,);
      await seedEmbeddingParents(db, largeIds,);
      for (const id of largeIds) {
        await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
      }

      nextEmbeddings = [[1, 0,],];
      await semanticRecall(db, largeIds, "cap log large", largeIds.length, 0,);
      await root.flush();

      expect(entries,).toHaveLength(1,);
      expect(entries[0]?.module,).toBe("memory-embeddings",);
      expect(String(entries[0]?.message,),).toContain("fetch order",);
      expect(entries[0]?.meta,).toEqual(
        expect.objectContaining({
          candidatesArrived: largeIds.length,
          candidatesKept: SEMANTIC_RECALL_CAP,
          topKArrived: largeIds.length,
          topKKept: SEMANTIC_RECALL_CAP,
          cap: SEMANTIC_RECALL_CAP,
        },),
      );

      entries.length = 0;
      const smallIds = ["cap-log-small-0", "cap-log-small-1",];
      await seedEmbeddingParents(db, smallIds,);
      for (const id of smallIds) {
        await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
      }

      nextEmbeddings = [[1, 0,],];
      // topK above the cap is a no-op when the candidate set already fits under it.
      await semanticRecall(db, smallIds, "cap log small", 100, 0,);
      await root.flush();

      expect(entries,).toHaveLength(0,);
    } finally {
      setGlobalLogger(prevRoot,);
    }
  });

  test("custom-embed search path emits exactly one truncation warning", async () => {
    const entries: Array<{
      message: string | Record<string, unknown>;
      module?: string;
      meta?: Record<string, unknown>;
    }> = [];

    const prevRoot = getLogger();
    const root = createLogger({ level: "warn", console: false, },);
    root.addTransport({
      name: "probe",
      async write(entry,) {
        entries.push(entry,);
      },
      async flush() {},
    },);

    setGlobalLogger(root,);

    try {
      const largeActorId = `cap-custom-large-${crypto.randomUUID()}`;
      await insertActors(db, "Cap Custom Large", { id: largeActorId, } as never,);
      for (let i = 0; i < SEMANTIC_RECALL_CAP + 6; i++) {
        const id = await insertActorMemories(db, largeActorId, `custom memory ${i}`,);
        await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
      }

      const smallActorId = `cap-custom-small-${crypto.randomUUID()}`;
      await insertActors(db, "Cap Custom Small", { id: smallActorId, } as never,);
      for (let i = 0; i < 2; i++) {
        const id = await insertActorMemories(db, smallActorId, `small memory ${i}`,);
        await storeEmbedding(db, id, new Float32Array([1, 0,],), "m",);
      }

      const { vector, } = createMemoryProviders(db, {
        embedQuery: async () => new Float32Array([1, 0,],),
      },);

      await vector(
        { q: "custom", mode: "vector", minScore: 0, topK: 100, },
        { kind: "memories", actorId: largeActorId, },
      );

      await root.flush();

      expect(entries,).toHaveLength(1,);
      expect(String(entries[0]?.message,),).toContain("fetch order",);
      expect(entries[0]?.meta,).toEqual(
        expect.objectContaining({
          candidatesArrived: SEMANTIC_RECALL_CAP + 6,
          candidatesKept: SEMANTIC_RECALL_CAP,
          cap: SEMANTIC_RECALL_CAP,
        },),
      );

      entries.length = 0;
      await vector(
        { q: "custom small", mode: "vector", minScore: 0, topK: 100, },
        { kind: "memories", actorId: smallActorId, },
      );

      await root.flush();

      expect(entries,).toHaveLength(0,);
    } finally {
      setGlobalLogger(prevRoot,);
    }
  });

  test("RERANK_MODEL reorders matches via the rerank endpoint", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[0.6, 0.8,],];
    // Cosine order vs query [0.6, 0.8]: rerank-1 (1.0), rerank-2 (0.6), rerank-3 (0).
    // The parent memories are created in beforeAll (they must exist for the FK);
    // only their text differs per test, and the rerank document fetch reads it.
    const texts: [string, string,][] = [
      ["rerank-1", "blue text",],
      ["rerank-2", "red text",],
      ["rerank-3", "green text",],
    ];

    for (const [id, content,] of texts) {
      await db.updateTable("actor_memories",).set({ content, },).where("id", "=", id,).execute();
    }

    await storeEmbedding(db, "rerank-1", new Float32Array([0.6, 0.8,],), "m",);
    await storeEmbedding(db, "rerank-2", new Float32Array([1, 0,],), "m",);
    await storeEmbedding(db, "rerank-3", new Float32Array([0.8, -0.6,],), "m",);
    nextRerank = { results: [{ index: 1, relevance_score: 0.99, }, { index: 0, relevance_score: 0.42, },], };
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2", "rerank-3",], "rerank me", 2, 0.3,);

    expect(rerankHits,).toBe(1,);
    expect(lastRerankBody?.model,).toBe("bge-reranker-under-test",);
    expect(lastRerankBody?.query,).toBe("rerank me",);
    // Documents arrive in cosine order; rerank-3 (0.0) is filtered by minScore
    // before the shortlist, so only the two surviving matches are reranked.
    expect(lastRerankBody?.documents,).toEqual(["blue text", "red text",],);
    expect(lastRerankBody?.top_n,).toBe(2,);
    // Rerank order wins; `score` is the rerank value while `cosineScore` keeps
    // the cosine value the injection gate compares against its floor.
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-2", "rerank-1",],);
    expect(matches[0]?.score,).toBeCloseTo(0.99, 5,);
    expect(matches[1]?.score,).toBeCloseTo(0.42, 5,);
    expect(matches[0]?.cosineScore,).toBeCloseTo(0.6, 4,);
    expect(matches[1]?.cosineScore,).toBeCloseTo(1, 4,);
  });

  test("a honkbox-shaped score field reorders the matches", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[0.6, 0.8,],];
    const texts: [string, string,][] = [
      ["rerank-1", "blue text",],
      ["rerank-2", "red text",],
    ];

    for (const [id, content,] of texts) {
      await db.updateTable("actor_memories",).set({ content, },).where("id", "=", id,).execute();
    }

    await storeEmbedding(db, "rerank-1", new Float32Array([0.6, 0.8,],), "m",);
    await storeEmbedding(db, "rerank-2", new Float32Array([1, 0,],), "m",);
    // honkbox sends `score`, not `relevance_score`.
    nextRerank = { results: [{ index: 1, score: 0.99, }, { index: 0, score: 0.42, },], };
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2",], "rerank me", 2, 0.3,);

    expect(rerankHits,).toBe(1,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-2", "rerank-1",],);
    expect(matches[0]?.score,).toBeCloseTo(0.99, 5,);
    expect(matches[1]?.score,).toBeCloseTo(0.42, 5,);
  });

  test("a garbage rerank score fails open to the cosine order", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[0.6, 0.8,],];
    nextRerank = { results: [{ index: 0, score: "high", },], };
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2",], "garbage score", 2, 0.3,);

    expect(rerankHits,).toBe(1,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-1", "rerank-2",],);
    expect(matches[0]?.score,).toBeCloseTo(1, 4,);
  });

  test("tiny rerank scores never overwrite the preserved cosine values", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[0.6, 0.8,],];
    // Rerankers may emit tiny/negative relevance numbers that are meaningless
    // on the cosine scale; the injection gate must still see the cosine values.
    nextRerank = { results: [{ index: 1, relevance_score: 0.01, }, { index: 0, relevance_score: -2.5, },], };
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2",], "tiny rerank", 2, 0.3,);

    expect(rerankHits,).toBe(1,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-2", "rerank-1",],); // rerank order
    expect(matches[0]?.score,).toBeCloseTo(0.01, 5,);
    expect(matches[1]?.score,).toBeCloseTo(-2.5, 5,);
    expect(matches[0]?.cosineScore,).toBeCloseTo(0.6, 4,);
    expect(matches[1]?.cosineScore,).toBeCloseTo(1, 4,);
  });

  test("rerank failure fails open to the cosine order and scores", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[0.6, 0.8,],];
    nextRerank = null; // fake server responds 500
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2", "rerank-3",], "fail open", 2, 0.3,);

    expect(rerankHits,).toBe(1,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-1", "rerank-2",],);
    expect(matches[0]?.score,).toBeCloseTo(1, 4,);
    expect(matches[1]?.score,).toBeCloseTo(0.6, 4,);
  });

  test("rerank index outside the shortlist fails open to the cosine order", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[0.6, 0.8,],];
    // A shortlist of 2 but an index of 7: the index mapping in semanticRecall
    // throws, and the stage must fail open rather than crash the recall.
    //
    // This replaced "missing actor_memories text fails open", which seeded a
    // stored vector with no parent memory row. 024's FK makes that state
    // impossible, so the guard in fetchMemoryTexts is no longer reachable that
    // way; this exercises the same catch block through a route that is real.
    nextRerank = { results: [{ index: 7, relevance_score: 1, },], };
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2",], "ghost", 2, 0.3,);

    expect(rerankHits,).toBe(1,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-1", "rerank-2",],);
    expect(matches[0]?.score,).toBeCloseTo(1, 4,);
  });

  test("MMR diversifies near-duplicate rerank results", async () => {
    process.env.RERANK_MODEL = "bge-reranker-under-test";
    nextEmbeddings = [[1, 0,],];
    // Rerank prefers the near-duplicate pair (a, b) over the orthogonal c.
    // MMR at lambda 0.7 demotes b below c: c = 0.42, b = 0.33.
    const vectors: [string, Float32Array, number,][] = [
      ["mmr-a", new Float32Array([1, 0,],), 0.95,],
      ["mmr-b", new Float32Array([1, 0,],), 0.9,],
      ["mmr-c", new Float32Array([0, 1,],), 0.6,],
    ];

    await seedEmbeddingParents(db, vectors.map(([id,],) => id),);
    for (const [id, vector,] of vectors) {
      await storeEmbedding(db, id, vector, "m",);
    }

    nextRerank = {
      results: [{ index: 0, relevance_score: 0.95, }, { index: 1, relevance_score: 0.9, }, {
        index: 2,
        relevance_score: 0.6,
      },],
    };

    rerankHits = 0;

    const matches = await semanticRecall(db, vectors.map(([id,],) => id), "diverse", 3, 0,);

    expect(rerankHits,).toBe(1,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["mmr-a", "mmr-c", "mmr-b",],);
  });

  test("no RERANK_MODEL keeps rerank disabled with zero fetches", async () => {
    delete process.env.RERANK_MODEL;
    nextEmbeddings = [[0.6, 0.8,],];
    rerankHits = 0;

    const matches = await semanticRecall(db, ["rerank-1", "rerank-2", "rerank-3",], "disabled", 2, 0.3,);

    expect(rerankHits,).toBe(0,);
    expect(matches.map((m,) => m.memoryId),).toEqual(["rerank-1", "rerank-2",],);
    expect(matches[0]?.score,).toBeCloseTo(1, 4,);
  });

  // ── Failure propagation of the embed/vector legs (Promise.all, :336) ────────

  test("embedText rejection rejects the whole recall with no partial results", async () => {
    await storeEmbedding(db, "recall-a", new Float32Array([0.6, 0.8,],), "m",);
    nextEmbeddings = { error: "model exploded", };

    // Unlike the rerank stage, the embed leg is not wrapped in a fail-open
    // handler: the Promise.all pair fails closed and rejects the recall.
    const recall = semanticRecall(db, ["recall-a",], "boom",);
    expect(recall,).rejects.toThrow("model exploded",);
  });

  test("getStoredVectors rejection rejects the whole recall", async () => {
    // A proxy that throws when the vector table is selected simulates a
    // failing storage layer without touching the real db.
    const breakingDb = new Proxy(db, {
      get(target, prop, receiver,) {
        if (prop === "selectFrom") {
          return (table: string,) => {
            if (table === "memory_embeddings") {
              throw new Error("vector store unavailable",);
            }

            return (Reflect.get(target, prop, receiver,) as (t: string,) => unknown).call(target, table,);
          };
        }

        return Reflect.get(target, prop, receiver,);
      },
    },);

    nextEmbeddings = [[0.6, 0.8,],];
    const recall = semanticRecall(breakingDb as unknown as Kysely<DB>, ["recall-a",], "db boom",);
    expect(recall,).rejects.toThrow("vector store unavailable",);
  });

  test("an empty query string is still embedded (no query short-circuit)", async () => {
    nextEmbeddings = [[0.6, 0.8,],];
    resetEmbedBodies();

    await semanticRecall(db, ["recall-a",], "",);

    expect(lastEmbedBody,).toBeDefined();
    expect(lastEmbedBody?.input,).toEqual(["",],);
  });

  test("zero stored vectors still embed the query and return an empty list", async () => {
    // Candidate ids without any stored vector rows: the embed leg still runs.
    nextEmbeddings = [[0.6, 0.8,],];
    resetEmbedBodies();

    const matches = await semanticRecall(db, ["recall-no-vector",], "still embeds",);

    expect(lastEmbedBody,).toBeDefined();
    expect(lastEmbedBody?.input,).toEqual(["still embeds",],);
    expect(matches,).toEqual([],);
  });

  test("a rejection after the sibling promise resolved leaks no unhandled rejection", async () => {
    // Vector leg resolves fast (real db); the embed leg is held by the gate,
    // so its rejection lands strictly after Promise.all already has one
    // resolved input. Promise.all must keep handling that rejection.
    const gate = Promise.withResolvers<void>();
    embedGate = gate.promise;
    nextEmbeddings = { error: "late embed explosion", };

    let unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown,) => {
      unhandled.push(reason,);
    };

    process.on("unhandledRejection", onUnhandled,);

    try {
      const recall = semanticRecall(db, ["recall-a",], "late boom",);
      // One macrotask turn guarantees the vector leg (synchronous SQLite +
      // microtasks) has settled while the embed leg is still gated.
      await new Promise<void>((resolve,) => setTimeout(resolve, 0,));
      gate.resolve();

      await recall.then(
        () => {
          throw new Error("recall should have rejected",);
        },
        (error: unknown,) => {
          expect((error as Error).message,).toBe("late embed explosion",);
        },
      );

      // A tick for any unhandled-rejection bookkeeping after the rejection.
      await new Promise<void>((resolve,) => setTimeout(resolve, 0,));
      expect(unhandled,).toEqual([],);
    } finally {
      embedGate = undefined;
      process.off("unhandledRejection", onUnhandled,);
    }
  });
});
