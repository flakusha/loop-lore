// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /rag-search, /rag-ask — RAG retrieval over world/character lore.
 *
 * Searches world_lore_entries and actor_lore_entries using keyword matching,
 * plus the blind-token tier over `*_lore_search_tokens` when
 * `ENABLE_TOKEN_INDEXING=1` (silent no-op otherwise — same contract as the
 * message tier in `src/search/`). When the RAG epic lands, swap to FTS5 over
 * the documents table.
 */

import type { Kysely, } from "kysely";
import { callAux, } from "../../aux-pipeline";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { resolveSystemPrompt, } from "../../prompts";
import { requireWorldAccess, } from "../../routes/worlds/access";
import { type LoreTokenMatch, matchLoreEntriesByTokens, } from "../../search";
import { quotaGate, } from "../quota/gate";
import { wrapSection, } from "../xml-utils";
import { type CommandContext, type CommandResult, registerCommand, } from "./registry";

interface LoreHit {
  id: string;
  name: string;
  content: string;
  source: "world" | "actor";
  score: number;
  /** True when matched only via HMAC token (blind-index tier). */
  encryptedMatch?: boolean;
}

/** Resolve the lore table backing one source domain. */
function loreTable(source: "world" | "actor",): "world_lore_entries" | "actor_lore_entries" {
  return source === "world" ? "world_lore_entries" : "actor_lore_entries";
}

/**
 * Hydrate one domain's token matches into lore hits, applying the same
 * visibility filters as the keyword tier (enabled entries in this world).
 * @param db - typed Kysely instance
 * @param source - which lore table the matches came from
 * @param matches - token matches to hydrate
 * @param worldId - world ID for scoping
 * @returns lore hits scored by shared-token count
 */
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

/**
 * Search lore entries for keyword matches.
 * @param db - typed Kysely instance
 * @param query - search query
 * @param worldId - world ID for scoping
 * @returns ranked lore hits
 */
async function searchLore(db: Kysely<DB>, query: string, worldId: string,): Promise<LoreHit[]> {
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

  // Token tier (ENABLE_TOKEN_INDEXING): blind-token matches over the lore
  // search-token tables, derived with the world owner's key. Silent no-op
  // when the flag is off or the owner has no usable secret — same contract
  // as the message token tier. Keyword hits win on id collisions (their
  // score already counts the matched terms).
  const seen = new Set(hits.map((h,) => h.id),);
  const tokenMatches = (await matchLoreEntriesByTokens(db, { worldId, query, },))
    .filter((m,) => !seen.has(m.entryId,));

  const tokenHits = [
    ...await hydrateTokenHits(
      db,
      "world",
      tokenMatches.filter((m,) => m.source === "world"),
      worldId,
    ),
    ...await hydrateTokenHits(
      db,
      "actor",
      tokenMatches.filter((m,) => m.source === "actor"),
      worldId,
    ),
  ];

  return [...hits, ...tokenHits,].sort((a, b,) => b.score - a.score).slice(0, 10,);
}

/** An error result that answers the RAG command outright. */
type RagContextFail = { error: CommandResult; db?: undefined; config?: undefined; worldId?: undefined };
/** A resolved rag-search context (no config needed). */
type RagContextSearch = { error?: undefined; db: Kysely<DB>; config?: undefined; worldId: string };
/** A resolved rag-ask context (config guaranteed present). */
type RagContextAsk = { error?: undefined; db: Kysely<DB>; config: Config; worldId: string };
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

  return { db, ...(config !== undefined ? { config, } : {}), worldId, };
}

registerCommand("rag-search", async (args, ctx,): Promise<CommandResult> => {
  const query = args.join(" ",).trim();
  const resolved = await resolveRagContext("rag-search", args, ctx, false,);
  if (resolved.error) { return resolved.error; }
  const { db, worldId, } = resolved;

  const hits = await searchLore(db, query, worldId,);
  if (hits.length === 0) {
    return { systemMessage: `No results for "${query}".`, handled: true, };
  }

  const formatted = hits.map((h,) => {
    const excerpt = h.content.slice(0, 200,);
    return `- **${h.name}** (${h.source}): ${excerpt}`;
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
  const { db, config, worldId, } = resolved;

  const hits = await searchLore(db, query, worldId,);
  if (hits.length === 0) {
    return { systemMessage: `No results for "${query}".`, handled: true, };
  }

  const context = hits.map((h,) => `[${h.source}] ${h.name}: ${h.content}`).join("\n\n",);
  // ragAsk resolves the answer base; the retrieved context is appended here.
  const messages = [
    {
      role: "system" as const,
      content: `${resolveSystemPrompt(config.templates?.llm, "ragAsk",)}\n\nContext:\n${
        wrapSection("rag_context", context,)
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

  const citations = hits.map((h,) => `${h.name} (${h.source})`).join(", ",);
  return {
    systemMessage: `${result.content}\n\n**Sources:** ${citations}`,
    action: "rag-answer",
    actionPayload: { answer: result.content, citations: hits, },
    handled: true,
  };
}, { requiredRole: "member", capabilities: ["read-lore", "network", "cross-user",], },);
