// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 400
/**
 * /rag-search, /rag-ask — world-scoped RAG retrieval over ingested documents.
 *
 * Both commands resolve the active world, enforce world access, and query the
 * shared RAG service (scoped FTS + optional vector candidates). No results or
 * retrieval failures stay handled command results rather than throws.
 */
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { Kysely, } from "kysely";
import type { RetrievedChunk, } from "../../rag/retrieve/types";
import { callAux, } from "../../aux-pipeline";
import { createRagService, } from "../../rag";
import { quotaGate, } from "../quota/gate";
import { requireWorldAccess, } from "../../routes/worlds/access";
import { resolveRagConfig, } from "../../config/sections/rag";
import { resolveSystemPrompt, } from "../../prompts";
import { type CommandContext, type CommandResult, registerCommand, } from "./registry";
import { type LoreTokenMatch, matchLoreEntriesByTokens, } from "../../search";
import { wrapSection, } from "../xml-utils";
import { wrapUntrusted, } from "../prompt/sections/system";

const RAG_COMMAND_TOP_K = 10;
const RETRIEVAL_FAILED = "**RAG unavailable:** retrieval failed.";

function chunkLabel(chunk: RetrievedChunk,): string {
  return chunk.title?.trim() || chunk.sourceId || chunk.documentId;
}

interface LoreHit {
  id: string;
  name: string;
  content: string;
  source: "world" | "actor";
  score: number;
  encryptedMatch?: boolean;
}

function loreTable(source: "world" | "actor",): "world_lore_entries" | "actor_lore_entries" {
  return source === "world" ? "world_lore_entries" : "actor_lore_entries";
}

async function hydrateTokenHits(
  db: Kysely<DB>,
  source: "world" | "actor",
  matches: LoreTokenMatch[],
  worldId: string,
): Promise<LoreHit[]> {
  if (matches.length === 0) { return []; }
  const ids = matches.map((m,) => m.entryId);
  const rows = await db
    .selectFrom(loreTable(source,),)
    .select(["id", "name", "content",],)
    .where("id", "in", ids,)
    .where("world_id", "=", worldId,)
    .where("enabled", "=", "enabled",)
    .execute();

  return rows.map((row,) => ({
    id: row.id,
    name: row.name ?? "",
    content: row.content,
    source,
    score: matches.find((m,) => m.entryId === row.id)?.hits ?? 1,
    encryptedMatch: true,
  }));
}

/** Legacy keyword + token search over world/actor lore entries. */
async function searchLoreHits(db: Kysely<DB>, query: string, worldId: string,): Promise<LoreHit[]> {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/,).filter((t,) => t.length > 0);
  if (terms.length === 0) { return []; }

  const hits: LoreHit[] = [];
  for (const source of ["world", "actor",] as const) {
    const rows = await db
      .selectFrom(loreTable(source,),)
      .select(["id", "name", "content",],)
      .where("world_id", "=", worldId,)
      .where("enabled", "=", "enabled",)
      .execute();

    for (const row of rows) {
      const text = `${row.name} ${row.content}`.toLowerCase();
      const score = terms.filter((t,) => text.includes(t,)).length;
      if (score > 0) { hits.push({ id: row.id, name: row.name ?? "", content: row.content, source, score, },); }
    }
  }

  const seen = new Set(hits.map((h,) => h.id),);
  const tokenMatches = (await matchLoreEntriesByTokens(db, { worldId, query, },))
    .filter((m,) => !seen.has(m.entryId,));

  const tokenHits = [
    ...await hydrateTokenHits(db, "world", tokenMatches.filter((m,) => m.source === "world"), worldId,),
    ...await hydrateTokenHits(db, "actor", tokenMatches.filter((m,) => m.source === "actor"), worldId,),
  ];

  return [...hits, ...tokenHits,].sort((a, b,) => b.score - a.score).slice(0, RAG_COMMAND_TOP_K,);
}

function loreHitsToChunks(hits: LoreHit[],): RetrievedChunk[] {
  return hits.map((hit,) => ({
    chunkId: `lore:${hit.source}:${hit.id}`,
    documentId: `lore:${hit.source}:${hit.id}`,
    sourceKind: hit.source,
    sourceId: hit.id,
    title: hit.name,
    content: hit.content,
    score: hit.score,
    chunkIndex: 0,
  }));
}

type RetrievalResult =
  | { error: CommandResult; hits?: undefined }
  | { error?: undefined; hits: RetrievedChunk[] };

/**
 * Retrieve world-scoped chunks through the shared RAG service, converting any
 * retrieval failure into a handled command result.
 * @param db - typed Kysely instance
 * @param query - raw command query
 * @param worldId - active world scope
 * @returns retrieved chunks, or an error command result
 */
async function retrieveHits(
  db: Kysely<DB>,
  query: string,
  worldId: string,
  userId: string | null,
  chatId: string,
): Promise<RetrievalResult> {
  try {
    const hits = await createRagService({ db, },).retrieve(query, {
      scope: { worldId, chatId, ...(userId !== null ? { userId, } : {}), },
      topK: RAG_COMMAND_TOP_K,
      timeoutMs: resolveRagConfig(undefined,).retrieveTimeoutMs,
    },);

    if (hits.length > 0) { return { hits, }; }

    return { hits: loreHitsToChunks(await searchLoreHits(db, query, worldId,),), };
  } catch {
    return { error: { systemMessage: RETRIEVAL_FAILED, handled: true, }, };
  }
}

/** An error result that answers the RAG command outright. */
type RagContextFail = { error: CommandResult; db?: undefined; config?: undefined; worldId?: undefined };
/** A resolved rag-search context (no config needed). */
type RagContextSearch = {
  error?: undefined;
  db: Kysely<DB>;
  config?: undefined;
  worldId: string;
  userId: string | null;
};
/** A resolved rag-ask context (config guaranteed present). */
type RagContextAsk = { error?: undefined; db: Kysely<DB>; config: Config; worldId: string; userId: string | null };
type RagContext = RagContextFail | RagContextSearch | RagContextAsk;

/**
 * Shared RAG command preamble: quota gate, usage line, db/config presence and
 * world access. The requireConfig flag keeps rag-ask's error precedence unchanged.
 * @param command - the invoking command id (quota + usage strings)
 * @param args - raw command args
 * @param ctx - the command context
 * @param requireConfig - whether a missing config is its own error (rag-ask)
 * @returns {Promise<RagContext>} the resolved context, or an error result
 */
async function resolveRagContext(
  command: "rag-search",
  args: string[],
  ctx: CommandContext,
  requireConfig: false,
): Promise<RagContextFail | RagContextSearch>;
async function resolveRagContext(
  command: "rag-ask",
  args: string[],
  ctx: CommandContext,
  requireConfig: true,
): Promise<RagContextFail | RagContextAsk>;
async function resolveRagContext(
  command: "rag-search" | "rag-ask",
  args: string[],
  ctx: CommandContext,
  requireConfig: boolean,
): Promise<RagContext> {
  const quota = quotaGate(ctx.userId ?? null, command,);
  if (quota) { return { error: quota, }; }

  const query = args.join(" ",).trim();
  if (!query) {
    return {
      error: {
        systemMessage: "Usage: /" + command + " <" + (command === "rag-ask" ? "question" : "query") + ">",
        handled: true,
      },
    };
  }

  const db = ctx.db;
  if (!db) {
    return { error: { systemMessage: "**RAG unavailable:** command context missing database.", handled: true, }, };
  }

  let config: Config | undefined = undefined;
  if (requireConfig) {
    config = ctx.config;
    if (!config) {
      return { error: { systemMessage: "**RAG unavailable:** command context missing config.", handled: true, }, };
    }
  }

  const worldId = ctx.activeChat?.worldId ?? "default";
  const denied = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (denied) {
    return { error: { systemMessage: "**Access denied:** cannot search documents in this world.", handled: true, }, };
  }

  return { db, ...(config !== undefined ? { config, } : {}), worldId, userId: ctx.userId ?? null, };
}

registerCommand("rag-search", async (args, ctx,): Promise<CommandResult> => {
  const query = args.join(" ",).trim();
  const resolved = await resolveRagContext("rag-search", args, ctx, false,);
  if (resolved.error) { return resolved.error; }
  const { db, worldId, userId, } = resolved;

  const retrieved = await retrieveHits(db, query, worldId, userId, ctx.chatId,);
  if (retrieved.error) { return retrieved.error; }
  const hits = retrieved.hits;
  if (hits.length === 0) {
    return { systemMessage: `No results for "${query}".`, handled: true, };
  }

  const formatted = hits.map((h,) => {
    const excerpt = h.content.slice(0, 200,);
    return `- **${chunkLabel(h,)}** (${h.sourceKind}, chunk ${h.chunkIndex}): ${excerpt}`;
  },).join("\n",);

  return {
    systemMessage: `**RAG Results (${hits.length}):**\n\n${formatted}`,
    action: "rag-results",
    actionPayload: { hits, },
    handled: true,
  };
}, { requiredRole: "member", capabilities: ["read-lore", "cross-user",], },);

registerCommand("rag-ask", async (args, ctx,): Promise<CommandResult> => {
  const query = args.join(" ",).trim();
  const resolved = await resolveRagContext("rag-ask", args, ctx, true,);
  if (resolved.error) { return resolved.error; }
  const { db, config, worldId, userId, } = resolved;

  const retrieved = await retrieveHits(db, query, worldId, userId, ctx.chatId,);
  if (retrieved.error) { return retrieved.error; }
  const hits = retrieved.hits;
  if (hits.length === 0) {
    return { systemMessage: `No results for "${query}".`, handled: true, };
  }

  // Chunk text is user-uploaded content: neutralize forged section/sandbox
  // closers, then wrap as data-only untrusted content (rag-context Y-3 pattern).
  const context = hits
    .map((h,) =>
      `[chunk:${h.chunkId}] ${chunkLabel(h,)} (${h.sourceKind}/${h.sourceId}, chunk ${h.chunkIndex}): ${h.content}`
    )
    .join("\n\n",)
    .replace(/<\/?(untrusted_user_content|rag_context)\b/gi, (tag,) => tag.replace("<", "‹",),);

  // ragAsk resolves the answer base; the retrieved context is appended here.
  const messages = [
    {
      role: "system" as const,
      content: `${resolveSystemPrompt(config.templates?.llm, "ragAsk",)}\n\nContext:\n${
        wrapSection("rag_context", wrapUntrusted("rag.command_context", context,),)
      }`,
    },
    { role: "user" as const, content: query, },
  ];

  const result = await callAux("rag-ask", config, db, messages, {
    userId: ctx.userId,
    chatId: ctx.chatId,
  },);

  if (!result) {
    return { systemMessage: "**RAG unavailable:** no answer service configured.", handled: true, };
  }

  const citations = hits.map((h,) => `${chunkLabel(h,)} (${h.sourceKind}, ${h.chunkId})`).join(", ",);
  return {
    systemMessage: `${result.content}\n\n**Sources:** ${citations}`,
    action: "rag-answer",
    actionPayload: { answer: result.content, citations: hits, },
    handled: true,
  };
}, { requiredRole: "member", capabilities: ["read-lore", "network", "cross-user",], },);
