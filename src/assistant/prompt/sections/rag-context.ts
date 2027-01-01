// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Retrieved-document context section.
 *
 * Queries the RAG store with the latest user message and injects the most
 * relevant chunks, each labelled with a citation marker the model can reuse.
 * Retrieval is scoped to the caller, the chat and the chat's world - the same
 * tuple the upload route stores - so documents from other chats or users can
 * never enter the prompt. Returns [] (byte-identical prompt) when there is no
 * query, no hit, or the store is unreachable.
 */
import { resolveRagConfig, } from "../../../config/sections/rag";
import { getLogger, } from "../../../logger";
import type { RetrievedChunk, RetrieveScope, } from "../../../rag/retrieve/types";
import { createRagService, } from "../../../rag/service";
import { wrapSection, } from "../../xml-utils";
import { resolveSectionBudget, } from "../budgets";
import type { AssembleContext, SectionBuilder, } from "../types";
import { wrapUntrusted, } from "./system";

/** Cap on injected chunks; the service's token budget bounds the rest. */
const MAX_RESULTS = 5;

async function latestUserQuery(ctx: AssembleContext,): Promise<string> {
  const row = await ctx.db
    .selectFrom("messages",)
    .select("content",)
    .where("chat_id", "=", ctx.chat.id,)
    .where("role", "=", "user",)
    .orderBy("created_at", "desc",)
    .limit(1,)
    .executeTakeFirst();

  return (row?.content ?? "").trim();
}

/** Scope shared with the upload route: caller + chat + the chat's world. */
function retrievalScope(ctx: AssembleContext,): RetrieveScope {
  return {
    ...(ctx.params.userId !== undefined ? { userId: ctx.params.userId, } : {}),
    ...(ctx.chat.world_id ? { worldId: ctx.chat.world_id, } : {}),
    chatId: ctx.chat.id,
  };
}

function renderChunks(chunks: RetrievedChunk[],): string {
  return chunks
    .map((chunk, index,) => {
      const label = chunk.title ?? chunk.sourceId;
      const where = chunk.sourceUri ?? `${chunk.sourceKind}:${chunk.sourceId}`;
      return `[${index + 1}] ${label} (${where}, chunk ${chunk.chunkIndex + 1})\n${chunk.content}`;
    },)
    .join("\n\n",);
}

export const ragContextSection: SectionBuilder = {
  name: "ragContext",
  enabled: (ctx,) => resolveRagConfig(ctx.config?.rag,).enabled,
  build: async (ctx,) => {
    if (!resolveRagConfig(ctx.config?.rag,).enabled) { return []; }

    let query: string;
    try {
      query = await latestUserQuery(ctx,);
    } catch (err) {
      getLogger().warn("rag context section: query lookup skipped", {
        err: err instanceof Error ? err.message : String(err,),
        chatId: ctx.chat.id,
      },);

      return [];
    }

    if (query === "") { return []; }

    try {
      const service = createRagService({
        db: ctx.db,
        ...(ctx.ragEmbed !== undefined ? { embed: ctx.ragEmbed, } : {}),
      },);

      const rag = resolveRagConfig(ctx.config?.rag,);
      const chunks = await service.retrieve(query, {
        scope: retrievalScope(ctx,),
        topK: Math.min(rag.topK, MAX_RESULTS,),
        minScore: rag.minScore,
        maxTokens: await resolveSectionBudget(ctx, "rag",),
        rerank: rag.rerank,
        timeoutMs: rag.retrieveTimeoutMs,
      },);

      if (chunks.length === 0) { return []; }
      const header = "Sources retrieved for this turn. Cite them as [N] when you use them.";
      // Y-3: chunk text is user-uploaded content. Neutralize forged sandbox
      // closers, then wrap as data-only untrusted content (recent-events pattern).
      const scoped = renderChunks(chunks,).replace(/<\/?untrusted_user_content\b/gi, (tag,) => tag.replace("<", "‹",),);
      return [{
        role: "system",
        content: `${wrapSection("retrieved_context", header,)}\n\n${wrapUntrusted("rag.retrieved_chunks", scoped,)}`,
      },];
    } catch (err) {
      getLogger().warn("rag context section: retrieval skipped", {
        err: err instanceof Error ? err.message : String(err,),
        chatId: ctx.chat.id,
      },);

      return [];
    }
  },
};
