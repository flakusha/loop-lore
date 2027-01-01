// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the RAG assistant commands: /rag-search, /rag-ask.
 *
 * Documents are ingested lexically (embeddings disabled) into the shared RAG
 * tables, so retrieval runs scoped FTS through `createRagService` with no
 * network calls. Ranking and scoping come from the RAG service; these tests pin
 * command handle behaviour: world access, world-scoped hits, citations, and
 * no-results / unavailable paths.
 *
 * `callAux` is mocked behind the ISOLATED gate (bun's `mock.module` is
 * process-global — the repo's canonical gates run `--isolate`/`--parallel`,
 * and an unguarded stub would poison later files, BUG 9c8bea1).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";
import type { AuxCallResult, } from "../../aux-pipeline/types";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { ingestRagDocument, } from "../../rag/ingest/ingest";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorldLoreEntries, insertWorlds, } from "../../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import type { CommandContext, CommandHandler, } from "./registry";
import { getCommand, } from "./registry";

// Side-effect import: the rag handlers register themselves on module load.
import "./rag";

const callAuxMock = mock<
  (task: string, config: Config, db: Kysely<DB>, messages: unknown[], opts?: unknown,) => Promise<AuxCallResult | null>
>(() => Promise.resolve(null,));

if (ISOLATED) {
  mock.module("../../aux-pipeline", () => ({ callAux: callAuxMock, }),);
}

function mustGet(name: string,): CommandHandler {
  const handler = getCommand(name,);
  if (!handler) { throw new Error(`command not registered: ${name}`,); }
  return handler;
}

const ragSearch = mustGet("rag-search",);
const ragAsk = mustGet("rag-ask",);

const NO_AUX_CONFIG = {
  generation: { defaultProvider: "mock", defaultModels: { mock: "m", }, modelRoles: {}, },
} as unknown as Config;

function auxResult(content: string,): AuxCallResult {
  return { content, model: "m", provider: "mock", latencyMs: 1, promptTokens: 1, completionTokens: 1, };
}

describe("rag commands", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let otherId: string;
  let worldId: string;
  let otherWorldId: string;

  const ownerCtx = (overrides?: Partial<CommandContext>,): CommandContext => ({
    chatId: "chat-1",
    db,
    config: NO_AUX_CONFIG,
    userId: ownerId,
    activeChat: { id: "chat-1", worldId, },
    ...overrides,
  });

  async function ingestDoc(world: string, sourceId: string, title: string, text: string,): Promise<void> {
    const result = await ingestRagDocument(
      db,
      () => Promise.reject(new Error("embedder should not run for lexical-only ingest",),),
      {
        sourceKind: "manual",
        sourceId: `${world}:${sourceId}`,
        title,
        text,
        scope: { worldId: world, },
      },
      { embeddings: false, },
    );

    if (result.status !== "ingested") {
      throw new Error(`fixture ingest failed: ${result.reason ?? result.status}`,);
    }
  }

  beforeAll(async () => {
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    // FK-safe order: chunks clear FTS rows via delete trigger, then documents.
    for (
      const table of [
        "rag_chunk_embeddings",
        "rag_chunks",
        "rag_documents",
        "world_lore_entries",
        "actor_lore_entries",
        "actors",
        "worlds",
        "users",
      ] as const
    ) {
      await db.deleteFrom(table,).execute();
    }

    callAuxMock.mockClear();

    ownerId = `user-${crypto.randomUUID()}`;
    otherId = `user-${crypto.randomUUID()}`;
    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, },);
    await insertUsers(db, `other-${otherId}`, "Other", { id: otherId, },);

    worldId = `world-${crypto.randomUUID()}`;
    otherWorldId = `world-${crypto.randomUUID()}`;
    await insertWorlds(db, ownerId, "Lore World", { id: worldId, },);
    await insertWorlds(db, ownerId, "Other World", { id: otherWorldId, },);

    await ingestDoc(worldId, "drowned-city", "Drowned City", "The drowned city lies beneath the tide.",);
    await ingestDoc(worldId, "iria", "Iria", "Iria guards the tide gate.",);
    await ingestDoc(worldId, "horses", "Horses", "Unrelated trivia about horses.",);
    await ingestDoc(otherWorldId, "secret-city", "Secret City", "Hidden tide secret in another world.",);
  },);

  // ── /rag-search ───────────────────────────────────────────

  test("finds matching world-scoped documents and cites chunk ids", async () => {
    const result = await ragSearch(["tide",], ownerCtx(),);
    expect(result.handled,).toBe(true,);
    expect(result.action,).toBe("rag-results",);
    expect(result.systemMessage,).toContain("Drowned City",);
    expect(result.systemMessage,).toContain("Iria",);
    expect(result.systemMessage,).toContain("(manual, chunk 0)",);
    expect(result.systemMessage,).toContain("The drowned city lies beneath the tide.",);

    const hits = result.actionPayload!.hits as Array<{ chunkId: string; title?: string; content: string }>;
    expect(hits,).toHaveLength(2,);
    expect(hits.every((h,) => h.chunkId.startsWith("ragchunk_",)),).toBe(true,);
    expect(hits.map((h,) => h.title),).toContain("Drowned City",);
  });

  test("keeps other-world documents out of results", async () => {
    const result = await ragSearch(["tide",], ownerCtx(),);
    expect(result.systemMessage,).not.toContain("Secret City",);

    const hits = result.actionPayload!.hits as Array<{ documentId: string }>;
    const secret = await db
      .selectFrom("rag_documents",)
      .select("id",)
      .where("title", "=", "Secret City",)
      .executeTakeFirstOrThrow();

    expect(hits.some((h,) => h.documentId === secret.id),).toBe(false,);

    const other = await ragSearch(
      ["tide",],
      ownerCtx({
        chatId: "chat-2",
        activeChat: { id: "chat-2", worldId: otherWorldId, },
      },),
    );

    expect(other.systemMessage,).toContain("Secret City",);
    expect(other.systemMessage,).not.toContain("Drowned City",);
  });

  test("drops rows that match no term", async () => {
    const result = await ragSearch(["tide",], ownerCtx(),);
    expect(result.systemMessage,).not.toContain("Horses",);
  });

  test("falls back to world lore entries when no RAG documents match", async () => {
    await insertWorldLoreEntries(db, worldId, "The silver lock opens at moonrise.", {
      name: "Silver Lock",
    },);

    const result = await ragSearch(["silver",], ownerCtx(),);
    expect(result.action,).toBe("rag-results",);
    expect(result.systemMessage,).toContain("Silver Lock",);
  });

  test("reports no results for an unmatched query", async () => {
    const result = await ragSearch(["zzzznothing",], ownerCtx(),);
    expect(result.systemMessage,).toBe('No results for "zzzznothing".',);
    expect(result.action,).toBeUndefined();
  });

  test("shows usage with an empty query", async () => {
    expect((await ragSearch(["   ",], ownerCtx(),)).systemMessage,).toBe("Usage: /rag-search <query>",);
  });

  test("answers unavailable instead of throwing when ctx has no db", async () => {
    const result = await ragSearch(["tide",], { chatId: "chat-1", userId: ownerId, },);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain("**RAG unavailable:** command context missing database.",);
  });

  test("denies a caller who cannot access the world", async () => {
    const result = await ragSearch(["tide",], ownerCtx({ userId: otherId, },),);
    expect(result.systemMessage,).toBe("**Access denied:** cannot search documents in this world.",);
  });

  test("a query with no word characters yields no hits", async () => {
    const result = await ragSearch(["!!!",], ownerCtx(),);
    expect(result.systemMessage,).toBe('No results for "!!!".',);
  });

  test("reports retrieval failure instead of throwing when the index is unavailable", async () => {
    const broken = await createTestDb();
    try {
      await sql`DROP TABLE rag_chunks_fts`.execute(broken.db,);
      const userId = `broken-${crypto.randomUUID()}`;
      await insertUsers(broken.db, `broken-${userId}`, "Broken", { id: userId, },);
      const brokenWorld = `broken-world-${crypto.randomUUID()}`;
      await insertWorlds(broken.db, userId, "Broken World", { id: brokenWorld, },);

      const ctx: CommandContext = {
        chatId: "chat-1",
        db: broken.db,
        config: NO_AUX_CONFIG,
        userId,
        activeChat: { id: "chat-1", worldId: brokenWorld, },
      };

      const search = await ragSearch(["tide",], ctx,);
      expect(search.systemMessage,).toBe("**RAG unavailable:** retrieval failed.",);
      const ask = await ragAsk(["tide",], ctx,);
      expect(ask.systemMessage,).toBe("**RAG unavailable:** retrieval failed.",);
    } finally {
      await destroyTestDb(broken,);
    }
  });

  // ── /rag-ask ──────────────────────────────────────────────

  test("shows usage with an empty question", async () => {
    expect((await ragAsk(["  ",], ownerCtx(),)).systemMessage,).toBe("Usage: /rag-ask <question>",);
  });

  test("answers unavailable instead of throwing when ctx has no db", async () => {
    const result = await ragAsk(["tide",], { chatId: "chat-1", config: NO_AUX_CONFIG, userId: ownerId, },);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain("**RAG unavailable:** command context missing database.",);
  });

  test("answers unavailable instead of throwing when ctx has no config", async () => {
    const result = await ragAsk(["tide",], { chatId: "chat-1", db, userId: ownerId, },);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain("**RAG unavailable:** command context missing config.",);
  });

  test("denies a caller who cannot access the world", async () => {
    const result = await ragAsk(["tide",], ownerCtx({ userId: otherId, },),);
    expect(result.systemMessage,).toBe("**Access denied:** cannot search documents in this world.",);
  });

  // ── Aux-dependent /rag-ask behaviour ─────────────────────────
  //
  // These need the `callAux` double installed at the top of this file, and
  // `mock.module` is process-global: without per-file isolation it is NOT
  // installed, so the real callAux runs. Two of these then fail outright, and
  // "no answer service configured" passes for the WRONG reason (real callAux
  // also returns null rather than throwing). describeOrSkip makes the suite skip
  // out loud in a shared-process `bun test src/` run instead of reporting either
  // a false red or a false green. Everything above this block — retrieval,
  // ranking, world/asset denial, and every missing-db / missing-config path —
  // has no dependency on the double and runs everywhere.
  describeOrSkip("rag-ask aux integration", () => {
    test("the aux double is installed when the file is isolated", () => {
      expect(ISOLATED,).toBe(true,);
    });

    test("answers from the retrieved context and lists its sources", async () => {
      callAuxMock.mockImplementation(() => Promise.resolve(auxResult("The city drowned.",),));
      const result = await ragAsk(["where is the city",], ownerCtx(),);
      expect(result.handled,).toBe(true,);
      expect(result.action,).toBe("rag-answer",);
      expect(result.systemMessage,).toContain("The city drowned.",);
      expect(result.actionPayload!.answer,).toBe("The city drowned.",);

      const cites = result.actionPayload!.citations as Array<{ chunkId: string; title?: string; sourceKind: string }>;
      expect(cites.length,).toBeGreaterThan(0,);
      expect(cites.map((c,) => c.title),).toContain("Drowned City",);
      expect(cites.map((c,) => c.sourceKind),).toContain("manual",);
      const drowned = cites.find((c,) => c.title === "Drowned City")!;
      expect(result.systemMessage,).toContain(`Drowned City (manual, ${drowned.chunkId})`,);
      expect(result.systemMessage,).not.toContain("Secret City",);
    });

    test("passes the retrieved chunks to the aux model as system context", async () => {
      // Captured inside the double rather than via mock.calls — the arg list is
      // positional and easy to mis-index.
      let captured: Array<{ role: string; content: string }> = [];
      callAuxMock.mockImplementation((_task, _config, _db, messages,) => {
        captured = messages as Array<{ role: string; content: string }>;
        return Promise.resolve(auxResult("ok",),);
      },);

      await ragAsk(["tide",], ownerCtx(),);

      const chunk = await db
        .selectFrom("rag_chunks",)
        .innerJoin("rag_documents", "rag_documents.id", "rag_chunks.document_id",)
        .select(["rag_chunks.id", "rag_chunks.content",],)
        .where("rag_documents.title", "=", "Drowned City",)
        .executeTakeFirstOrThrow();

      expect(callAuxMock,).toHaveBeenCalled();
      expect(captured,).toHaveLength(2,);
      expect(captured[0]!.role,).toBe("system",);
      expect(captured[0]!.content,).toContain("Drowned City",);
      expect(captured[0]!.content,).toContain("Iria",);
      expect(captured[0]!.content,).toContain(`[chunk:${chunk.id}]`,);
      expect(captured[0]!.content,).toContain(chunk.content,);
      expect(captured[0]!.content,).toContain("<rag_context>",);
      expect(captured[0]!.content,).toContain("</rag_context>",);
      expect(captured[0]!.content,).not.toContain("Secret City",);
      expect(captured[1]!.role,).toBe("user",);
      expect(captured[1]!.content,).toBe("tide",);
    });

    test("answers unavailable when no aux provider is configured", async () => {
      callAuxMock.mockImplementation(() => Promise.resolve(null,));
      const result = await ragAsk(["tide",], ownerCtx(),);
      expect(result.systemMessage,).toBe("**RAG unavailable:** no answer service configured.",);
    });

    test("reports no results before calling the model", async () => {
      callAuxMock.mockImplementation(() => Promise.resolve(auxResult("should not happen",),));
      const result = await ragAsk(["zzzznothing",], ownerCtx(),);
      expect(result.systemMessage,).toBe('No results for "zzzznothing".',);
      expect(callAuxMock,).not.toHaveBeenCalled();
    });
  },);
});
