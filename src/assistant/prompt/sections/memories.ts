// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 363

/**
 * Memory section — the actor's most important memories, provision-filtered
 * by scope, privacy, shareability, and token budget, then injection-filtered
 * by probability, comfort, and context relevance.
 *
 * Phase 1b: semantic re-ranking — if Ollama is reachable, memories are
 * re-ranked by cosine similarity against recent conversation context after
 * privacy/provision filtering but before injection filtering.
 */
import { isSpoilerScopeActive, resolveSpoilerScope, UNRESTRICTED_SPOILER_SCOPE, } from "../../../chat/spoiler-free";
import { estimateTokens, } from "../../../chat/token-utils";
import { PROMPT_DEFAULTS, } from "../../../config/sections/prompt";
import { getLogger, } from "../../../logger";
import { recordAuditLog, } from "../../../memory/audit";
import { selectWithinBudget, } from "../../../memory/budget";
import { semanticRecall, } from "../../../memory/embeddings";
import {
  DEFAULT_INJECTION_CONFIG,
  extractMessageKeywords,
  type InjectionContext,
  loadInjectionHistory,
  resolveChatTurnNumber,
  selectMemoriesForInjection,
} from "../../../memory/injection";
import { DEFAULT_OWNER_INPUTS, resolveOwnerInjectionInputs, } from "../../../memory/injection/inputs";
import type { OwnerInjectionInputs, } from "../../../memory/injection/types";
import { provisionMemories, } from "../../../memory/provision";
import { touchMemories, } from "../../../memory/purge";
import type { MemoryEntry, } from "../../../memory/types";
import { wrapSection, } from "../../xml-utils";
import { resolveSectionBudget, } from "../budgets";
import type { SectionBuilder, } from "../types";
import {
  buildProvisionContext,
  chatHasMemoryCopies,
  fetchActorMemories,
  resolveChatScopeContext,
} from "./memories-helpers";
import {
  collectKeyphraseHits,
  fitKeyphraseHitsToBudget,
  submitKeyphraseRecalls,
} from "./memories-keyphrase";

export const memorySection: SectionBuilder = {
  name: "memories",
  enabled: () => true,
  build: async (ctx,) => {
    const spoilerScope = ctx.params.spoilerFree === true
      ? await resolveSpoilerScope(ctx.db, ctx.chat.id, { spoilerFree: true, },)
      : UNRESTRICTED_SPOILER_SCOPE;

    const allowedMessageIds = isSpoilerScopeActive(spoilerScope,)
      ? spoilerScope.allowedMessageIds
      : null;

    const baseCtx = await buildProvisionContext(
      ctx.db,
      ctx.actor.id,
      ctx.chat.id,
      ctx.chat.world_id,
      ctx.actor.id,
      { spoilerFree: ctx.params.spoilerFree === true, spoilerScope, },
    );

    const participantIds = baseCtx.participantIds;
    const promptCfg = ctx.config?.prompt;
    const speakerMemoryLimit = promptCfg?.memoryFetchLimit ?? PROMPT_DEFAULTS.memoryFetchLimit;
    const otherMemoryLimit = promptCfg?.memoryOtherParticipantLimit ??
      PROMPT_DEFAULTS.memoryOtherParticipantLimit;

    const otherParticipants: string[] = [];
    for (const p of participantIds) { if (p !== ctx.actor.id) { otherParticipants.push(p,); } }
    const ownerSources = [ctx.actor.id, ...otherParticipants,];
    // Timeline isolation (epic-memory-propagation): every owner's fetch is
    // scoped to this chat's timeline ('prime' fallback) up front.
    const { timelineId, } = await resolveChatScopeContext(ctx.db, ctx.chat.id,);
    const provisionTasks = Array.from(ownerSources, async (ownerId,) => {
      const isSpeaker = ownerId === ctx.actor.id;
      // When the chat carries chat-scoped copies of an actor's memories
      // (memory-carry flow), inject only those copies so the carry mode
      // (full/selective/fresh) chosen at chat creation is honored.
      const hasCopies = await chatHasMemoryCopies(ctx.db, ownerId, ctx.chat.id,);
      const rows = await fetchActorMemories(ctx.db, {
        actorId: ownerId,
        limit: isSpeaker ? speakerMemoryLimit : otherMemoryLimit,
        onlyChatId: hasCopies ? ctx.chat.id : undefined,
        timelineId,
        worldVersion: baseCtx.worldVersion,
        branchId: baseCtx.branchId,
      },);

      if (rows.length === 0) { return []; }
      // Per-owner context = the viewer's baseCtx with the owner swapped:
      // participants, trust, timeline and party lineage are owner-independent.
      const result = provisionMemories(rows, { ...baseCtx, ownerId, }, Number.MAX_SAFE_INTEGER,);
      return result.accepted;
    },);

    const provisionResults = await Promise.allSettled(provisionTasks,);
    const provisioned: MemoryEntry[][] = [];
    for (const r of provisionResults) {
      if (r.status === "rejected") { throw r.reason; }
      provisioned.push(r.value,);
    }

    const allAccepted: MemoryEntry[] = [];
    for (const list of provisioned) { for (const m of list) { allAccepted.push(m,); } }
    if (allAccepted.length === 0) { return []; }

    // Keyphrase-triggered journal recall (TASK-KEYPHRASE-RECALL): matched
    // entries are forced into this prompt below, past the probabilistic
    // injection filter — never past provision/privacy (they came from
    // allAccepted). Cooldown lives in the keyphrase-recall module.
    const keyphraseHits = await collectKeyphraseHits(ctx, allAccepted,);

    // Forced recalls share the section budget: charge them BEFORE selection
    // so up to 20 keyphrase hits cannot overflow the section afterward.
    const memoryBudget = await resolveSectionBudget(ctx, "memory",);
    const pinnedTokens = allAccepted.reduce(
      (sum, m,) => sum + (m.pinned ? estimateTokens(m.content,) : 0),
      0,
    );

    const fittedForced = fitKeyphraseHitsToBudget(keyphraseHits, pinnedTokens, memoryBudget,);
    const forcedIds = new Set(fittedForced.map((m,) => m.id),);

    // ── Phase 1b: Semantic re-ranking ─────────────────────────────────────
    // If Ollama is reachable, use cosine similarity to re-rank non-pinned
    // memories against the last 5 messages.  Pinned memories are excluded
    // from re-ranking (they always stay at the top).
    const pinned = allAccepted.filter((m,) => m.pinned);
    const mutable = allAccepted.filter((m,) => !m.pinned);
    const scoreMap = new Map<string, number>();
    const cosineScoreMap = new Map<string, number>();
    if (mutable.length > 0) {
      try {
        const recentQuery = ctx.db
          .selectFrom("messages",)
          .select("content",)
          .where("chat_id", "=", ctx.chat.id,)
          .orderBy("created_at", "desc",)
          .limit(promptCfg?.memorySemanticWindowMessages ?? PROMPT_DEFAULTS.memorySemanticWindowMessages,);

        const recent = allowedMessageIds === null
          ? await recentQuery.execute()
          : allowedMessageIds.size === 0
          ? []
          : await recentQuery.where("id", "in", [...allowedMessageIds,],).execute();

        if (recent.length > 0) {
          const queryText = recent.map((r,) => r.content ?? "").join(" ",);
          const matched = await semanticRecall(
            ctx.db,
            mutable.map((m,) => m.id),
            queryText,
            mutable.length,
            promptCfg?.memorySemanticMinScore ?? PROMPT_DEFAULTS.memorySemanticMinScore,
            { viewerId: ctx.actor.id, participantIds, },
          );

          if (matched.length > 0) {
            for (const m of matched) {
              scoreMap.set(m.memoryId, m.score,);
              cosineScoreMap.set(m.memoryId, m.cosineScore,);
            }

            mutable.sort((a, b,) => {
              const sa = scoreMap.get(a.id,) ?? 0;
              const sb = scoreMap.get(b.id,) ?? 0;
              if (sa !== sb) { return sb - sa; }
              return b.importance - a.importance;
            },);
          }
        }
      } catch (err) {
        // Graceful degradation: if semantic recall fails (e.g. Ollama/embed
        // provider down), keep the keyword-ranked order and continue. The
        // token-budget + injection-filter phases below still run.
        getLogger().warn(
          "memory section: semantic re-rank skipped (provider unavailable)",
          {
            err: err instanceof Error ? err.message : String(err,),
            chatId: ctx.chat.id,
          },
        );
      }
    }

    const ranked = [...pinned, ...mutable,];

    // ── Phase 2: Injection filter ──────────────────────────────────────────
    let currentKeywords: string[] = [];
    try {
      const latestUserQuery = ctx.db
        .selectFrom("messages",)
        .select("content",)
        .where("chat_id", "=", ctx.chat.id,)
        .where("role", "=", "user",)
        .orderBy("created_at", "desc",)
        .limit(1,);

      const latestUserMessage = allowedMessageIds === null
        ? await latestUserQuery.executeTakeFirst()
        : allowedMessageIds.size === 0
        ? undefined
        : await latestUserQuery.where("id", "in", [...allowedMessageIds,],).executeTakeFirst();

      if (latestUserMessage) {
        currentKeywords = extractMessageKeywords(latestUserMessage.content,);
      }
    } catch (err) {
      getLogger().warn(
        "memory section: current-message keyword extraction skipped",
        {
          err: err instanceof Error ? err.message : String(err,),
          chatId: ctx.chat.id,
        },
      );
    }

    // ponytail: message count stands in for a turn; use the assembler's
    // canonical turn counter when it supplies one.
    const turnNumber = ctx.turnNumber ?? await resolveChatTurnNumber(ctx.db, ctx.chat.id,);
    const injectionHistory = ctx.injectionHistory ?? await loadInjectionHistory(ctx.db, ctx.chat.id,);

    const isPrivateChat = participantIds.length <= 2;
    const ownerIds = new Set<string>();
    for (const memory of ranked) {
      if (!forcedIds.has(memory.id,) && memory.actorId) { ownerIds.add(memory.actorId,); }
    }

    const ownerInputs = new Map<string, OwnerInjectionInputs>();
    for (const ownerId of ownerIds) {
      ownerInputs.set(
        ownerId,
        await resolveOwnerInjectionInputs(
          ctx.db,
          ctx.actor.id,
          ownerId,
          ctx.chat.world_id,
          isPrivateChat,
        ),
      );
    }

    const speakerInputs = ownerInputs.get(ctx.actor.id,) ?? DEFAULT_OWNER_INPUTS;
    if (ownerInputs.size > 0) {
      getLogger().debug("memory section: resolved owner injection inputs", {
        chatId: ctx.chat.id,
        viewerId: ctx.actor.id,
        ownerInputs: Array.from(ownerInputs, ([ownerId, inputs,],) => ({
          ownerId,
          averageIntimacy: inputs.averageIntimacy,
          moodModifier: inputs.moodModifier,
          comfort: inputs.comfort,
        }),),
      },);
    }

    const injectionCtx: InjectionContext = {
      chatId: ctx.chat.id,
      worldId: ctx.chat.world_id,
      locationId: ctx.chat.current_location_id,
      isPrivateChat,
      participantCount: participantIds.length,
      turnNumber,
      currentKeywords,
      averageIntimacy: speakerInputs.averageIntimacy,
      moodModifier: speakerInputs.moodModifier,
      ownerInputs,
      // Test seam: `decide.ts` falls back to `Math.random()` when this is
      // absent, which makes any `memorySection` end-to-end test probabilistic.
      randomFn: ctx.randomFn,
      semanticScores: cosineScoreMap,
    };

    // Rejected candidates must not hold budget hostage: the probabilistic
    // filter runs over the full ranked list first, so a rejection frees its
    // slot for the next ranked memory instead of leaving the prompt
    // half-empty (the prior order budgeted first and never backfilled).
    const injectionResult = selectMemoriesForInjection(
      ranked.filter((m,) => !forcedIds.has(m.id,)),
      DEFAULT_INJECTION_CONFIG,
      injectionCtx,
      undefined,
      injectionHistory,
    );

    // ── Phase 3: Token budget ──────────────────────────────────────────────
    // `prompt.memoryTokenBudget` (clamped; default 1024) scaled by the
    // world's context-share ratio (`worlds.prompt_budget_ratio`, theme-4
    // AC5; scale-then-clamp keeps the global ceiling) replaces the
    // historical hardcoded cap. Pinned memories are never dropped here.
    // Forced entries lead the budget selection (pinned-like) but were capped
    // above; the rest are admitted by importance under the same ceiling.
    const budgetCandidates = [
      ...fittedForced.map((m,) => ({ ...m, pinned: true, })),
      ...injectionResult.selected,
    ];

    const budgeted = selectWithinBudget(
      budgetCandidates,
      { maxTokens: memoryBudget, respectPins: true, },
    );

    if (budgeted.length === 0) { return []; }

    const keyphraseCtx = { ...ctx, turnNumber, readOnly: ctx.params.readOnly, };
    // Submit selected + forced hits through the assembly gate first: a
    // forced hit dropped by cross-system dedup must never start a recall
    // cooldown or write a keyphrase audit row.
    const finalInjected = await submitKeyphraseRecalls(
      keyphraseCtx,
      budgeted.filter((m,) => !forcedIds.has(m.id,)),
      budgeted.filter((m,) => forcedIds.has(m.id,)),
    );

    if (finalInjected.length === 0) { return []; }

    // Touch last_accessed on every injected memory (BUG-TOUCHMEMORY). Prompt
    // assembly must never fail because the touch write fails. Read-only
    // assembly (budget advisor) skips the write entirely.
    if (!ctx.params.readOnly) {
      try {
        await touchMemories(ctx.db, finalInjected.map((m,) => m.id),);
      } catch (err) {
        getLogger().warn(
          "memory section: failed to touch injected memories",
          {
            err: err instanceof Error ? err.message : String(err,),
            chatId: ctx.chat.id,
            memoryIds: finalInjected.map((m,) => m.id),
          },
        );
      }
    }

    const memoryText = finalInjected
      .map((m,) => `- [${m.memoryType}] ${m.content}`)
      .join("\n",);

    // FEAT-075: emit one `inject` audit row per prompt assembly, carrying
    // the full set of included memory IDs. This centralizes injection
    // tracking at the single point that decides what was actually injected.
    type AuditCitation = { memoryId: string; kind: "semantic" | "keyphrase" | "injected"; reason: string };
    const auditByActor = new Map<string, { memoryIds: string[]; citations: AuditCitation[] }>();
    const selectedWithActor = finalInjected.filter((m,) => typeof m.actorId === "string");
    for (const mem of selectedWithActor) {
      const actorId = mem.actorId as string;
      const group = auditByActor.get(actorId,) ?? { memoryIds: [], citations: [], };
      const citation: AuditCitation = forcedIds.has(mem.id,)
        ? { memoryId: mem.id, kind: "keyphrase", reason: "keyphrase match", }
        : mem.pinned
        ? { memoryId: mem.id, kind: "injected", reason: "pinned", }
        : cosineScoreMap.has(mem.id,)
        ? { memoryId: mem.id, kind: "semantic", reason: "semantic match", }
        : { memoryId: mem.id, kind: "injected", reason: "prompt selection", };

      group.memoryIds.push(mem.id,);
      group.citations.push(citation,);
      auditByActor.set(actorId, group,);
    }

    const auditEntries: Array<
      { memoryId: string; actorId: string; userId: string | null; action: "inject"; details: Record<string, unknown> }
    > = [];

    for (const [actorId, group,] of auditByActor.entries()) {
      auditEntries.push({
        memoryId: group.memoryIds[0] ?? actorId,
        actorId,
        userId: ctx.params.userId ?? null,
        action: "inject",
        details: {
          chatId: ctx.chat.id,
          turnNumber,
          memoryIds: group.memoryIds,
          citations: group.citations,
          actorCount: auditByActor.size,
        },
      },);
    }

    if (auditEntries.length > 0 && !ctx.params.readOnly) {
      await recordAuditLog(ctx.db, auditEntries,);
    }

    return [{ role: "system", content: wrapSection("memory_context", memoryText,), },];
  },
};
