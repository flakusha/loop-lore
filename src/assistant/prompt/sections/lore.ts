// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 281
// Measured 271 code lines (2026-12-19): bounded candidate loading and the reserved foreshadowing budget share one walk.

/**
 * Lore section — actor and world lore entries. Constant and non-selective
 * entries are always included; selective entries activate based on their
 * activation condition:
 *
 *   - default keyword keys: when one of `keys` appears in the scanned window,
 *   - `key_type === "regex"`: when any of `keys` (compiled as regex) matches
 *     the scanned conversation text,
 *   - `key_groups`: AND/OR keyword groups (inner array = AND, outer = OR).
 *
 * `scan_depth` controls how many recent user messages are scanned (default 1,
 * max 10). `activation_chance` (0..1) stochastically gates an otherwise-relevant
 * entry for ambient world-building. Entries with active cooldowns are excluded
 * until the cooldown expires. Entries with an audience scope
 * (race/profession/location) are filtered by the speaking actor's identity.
 *
 * Secret lore (084, epic-lore-knowledge): entries with a `reveal_condition`
 * (JSON) stay withheld until the condition is met — `keywords` matched
 * against the entry's scan window and/or `event` matched against the chat's
 * timeline events; `all`/`any` combine sub-conditions; malformed JSON fails
 * closed (same convention as invalid regex keys).
 *
 * Timeline scoping (084): rows with a `timeline_id` exist only on that
 * timeline branch — filtered at load time against `chats.timeline_id`
 * (see `lore-load.ts`); NULL rows are timeline-universal.
 *
 * Rarity (084): after activation, non-common entries are admitted by their
 * rarity weight (`LORE_RARITY_WEIGHTS`), so rare tiers surface sparingly.
 *
 * Lifecycle gate (TASK-world-lore-lifecycle-confidence-decay-distortion):
 * each world's `worlds.rules.lifecycle_config` may set a `min_confidence`
 * floor; rows whose `effectiveConfidence` (decay + distortion adjusted) drop
 * below the floor are dropped. Rows whose `distortion_level` crosses the
 * `distortion_cap` are wrapped in `<disputed>` so downstream consumers can
 * surface them with reduced trust. Defaults are identity for worlds that
 * have not opted in (`min_confidence = 25`, decay 0.5/day, cap 80).
 *
 * Inclusion groups (094, epic-lorebook-inclusion-groups): admitted entries
 * that share a non-empty `inclusion_group` are mutually exclusive — exactly
 * one of them fires per turn (the one that matched the most keys).
 *
 * Included entries are ordered by `priority` (high first) then insertion order.
 */
import { estimateTokens, } from "../../../chat/token-utils";
import { PROMPT_DEFAULTS, } from "../../../config/sections/prompt";
import { selectWithinBudget, } from "../../../memory/budget";
import { getConvergentEvents, } from "../../../story/timeline/convergence";
import { listPendingSteerings, } from "../../../story/timeline/event-steering";
import { isLoreVisibleTo, parseLoreScope, } from "../../lore/audience";
import type { ActorIdentity, } from "../../lore/audience";
import { passesRarityWeight, } from "../../lore/rarity-weight";
import {
  hasRevealCondition,
  parseRevealCondition,
  revealConditionMet,
} from "../../lore/reveal-condition";
import { wrapSection, } from "../../xml-utils";
import { resolveSectionBudget, } from "../budgets";
import { recentConversation, } from "../keywords";
import type { LoreScanReason, LoreScanTraceEntry, SectionBuilder, } from "../types";
import {
  admitExclusiveGroups,
  effectiveScanDepth,
  isCooldownExpired,
  matchSelectiveKeys,
  MAX_SCAN_DEPTH,
  passesActivationChance,
} from "./lore-activation";
import { isLoreDisputed, passesConfidenceFloor, } from "./lore-lifecycle-gate";
import { loadLore, } from "./lore-load";
import { logGroupAdmissions, logLoreScanTrace, } from "./lore-logger";
import { prefilterLoreEntries, } from "./lore-prefilter";
import type { LoreRow, } from "./lore-types";

/** Per-entry gate outcome: admitted, how many keys matched, and why. */
interface EntryAdmission {
  admitted: boolean;
  matched: number;
  reason: LoreScanReason;
}

export const loreSection: SectionBuilder = {
  name: "lore",
  enabled: (ctx,) => ctx.params.includeLore !== false,
  build: async (ctx,) => {
    const { chat, params, } = ctx;
    const loaded = await loadLore(ctx,);
    const identityWithLocation: ActorIdentity = {
      ...loaded.actorIdentity,
      locationId: chat.current_location_id ?? null,
    };

    // Compile the conversation scan window once. When selective keys are given
    // explicitly (e.g. from the UI), activate against those instead of the DB.
    // Otherwise scan up to the deepest scan_depth among entries that need a scan
    // (capped), deriving per-entry word/text slices from `recentMessages`.
    const allEntries: LoreRow[] = loaded.entries;
    const needsScan = allEntries.some(
      (e,) => !params.selectiveKeys && e.selective && !e.constant,
    );

    let maxDepth = 1;
    if (needsScan) {
      let deepest = 1;
      for (const entry of allEntries) {
        deepest = Math.max(deepest, effectiveScanDepth(entry.scan_depth, loaded.scanDepth,),);
      }

      maxDepth = Math.min(deepest, MAX_SCAN_DEPTH,);
    }

    // Conversation scan window, most recent first. When selective keys are given
    // explicitly (UI override) they stand in for the conversation.
    const scanned = params.selectiveKeys ? null : await recentConversation(ctx.db, params.chatId, maxDepth,);
    const recentMessages = params.selectiveKeys
      ? Array.from(params.selectiveKeys,)
      : scanned!.text.split("\n",);

    // Lowercased word set from a scan window — shared by the selective
    // activation matcher and reveal-condition keyword leaves.
    const windowWords = (window: string,): Set<string> => {
      const words = new Set<string>();
      for (const w of window.toLowerCase().split(/[^a-z0-9]+/i,)) {
        if (w) { words.add(w,); }
      }

      return words;
    };

    // FTS prefilter (AC3): drop entries whose plain-key activation cannot fire
    // for this window before any regex compile or window slice. The window is
    // the full scan (a superset of each entry's scan-depth slice) and the
    // activation gate below stays the final authority - the prefilter only
    // narrows, never decides.
    const ftsCandidates = await prefilterLoreEntries(ctx.db, allEntries, windowWords(recentMessages.join("\n",),),);

    // Final stochastic gates shared by every activation path: ambient
    // activation_chance, then rarity-weighted selection (epic-lore-knowledge).
    // Returns the stochastic gate that blocked the entry, or null to admit.
    // Order preserved: rarity is only rolled when activation_chance passes.
    const stochasticBlock = (entry: LoreRow,): LoreScanReason | null => {
      if (!passesActivationChance(entry.activation_chance, ctx.randomFn,)) { return "activation-chance"; }
      if (!passesRarityWeight(entry.rarity, ctx.randomFn,)) { return "rarity"; }
      return null;
    };

    const reject = (reason: LoreScanReason,): EntryAdmission => ({ admitted: false, matched: 0, reason, });

    const isRelevant = (entry: LoreRow,): EntryAdmission => {
      // Audience gate first — forbidden lore is never considered for activation.
      if (!isLoreVisibleTo({ audienceScope: parseLoreScope(entry.audience_scope,), }, identityWithLocation,)) {
        return reject("audience",);
      }

      // Lifecycle confidence floor (TASK-world-lore-lifecycle-confidence-decay-distortion).
      if (!passesConfidenceFloor(entry, loaded.lifecycleConfig,)) { return reject("confidence-floor",); }
      // Check cooldown second
      if (!isCooldownExpired(entry.last_activated, entry.cooldown_seconds,)) {
        return reject("cooldown",);
      }

      // Secret-lore reveal gate (084/epic-lore-knowledge): entries with a
      // reveal_condition stay withheld until conversation keywords or the
      // chat's timeline events satisfy the condition. Malformed conditions
      // fail closed — the entry is never revealed by accident.
      if (hasRevealCondition(entry.reveal_condition,)) {
        const revealWindow = recentMessages
          .slice(0, effectiveScanDepth(entry.scan_depth, loaded.scanDepth,),)
          .join("\n",);

        const condition = parseRevealCondition(entry.reveal_condition,);
        if (condition === null) { return reject("reveal-malformed",); }
        const met = revealConditionMet(condition, {
          words: windowWords(revealWindow,),
          timelineEventTypes: loaded.timelineEvents.eventTypes,
          timelineEventText: loaded.timelineEvents.descriptionText,
        },);

        if (!met) { return reject("reveal-unmet",); }
      }

      if (entry.constant || !entry.selective) {
        const block = stochasticBlock(entry,);
        return block ? reject(block,) : { admitted: true, matched: 0, reason: "admitted", };
      }

      // Selective: build the per-entry scan window (first `scanDepth` messages).
      const depth = effectiveScanDepth(entry.scan_depth, loaded.scanDepth,);
      const window = recentMessages.slice(0, depth,).join("\n",);
      const words = windowWords(window,);

      const match = matchSelectiveKeys(entry, words, window,);
      if (!match.active) { return reject("no-match",); }
      const block = stochasticBlock(entry,);
      return block ? reject(block,) : { admitted: true, matched: match.matched, reason: match.reason, };
    };

    const admittedEntries: LoreRow[] = [];
    const matchedKeys = new Map<LoreRow, number>();
    const trace: LoreScanTraceEntry[] = [];
    for (const entry of allEntries) {
      if (!ftsCandidates.has(entry.id,)) {
        trace.push({ entryId: entry.id, reason: "no-match", matched: 0, },);
        continue;
      }

      const outcome = isRelevant(entry,);
      trace.push({ entryId: entry.id, reason: outcome.reason, matched: outcome.matched, },);
      if (!outcome.admitted) { continue; }
      admittedEntries.push(entry,);
      matchedKeys.set(entry, outcome.matched,);
    }

    // Inclusion groups (094, epic-lorebook-inclusion-groups): entries sharing
    // a group are mutually exclusive — exactly one of them fires per turn.
    // Winner: most matched keys, then priority, then insertion order.
    // ponytail: one shallow row copy per admitted row to carry the matched-key count, so the admission pass stays
    // independent of the DB row type - the load query is capped at prompt.loreMaxCandidates, keeping the copy bounded.
    const groupAdmission = admitExclusiveGroups(
      admittedEntries.map((entry,) => ({
        ...entry,
        matched_keys: matchedKeys.get(entry,) ?? 0,
      })),
    );

    logGroupAdmissions(groupAdmission.decisions,);
    // Final-outcome reclassification: group losers fired the per-entry gates
    // but were excluded by the exclusive group pass.
    const groupAdmittedIds = new Set(groupAdmission.admitted.map((e,) => e.id),);
    for (const t of trace) {
      if (
        (t.reason === "admitted" || t.reason === "matched" || t.reason === "no-keys") &&
        !groupAdmittedIds.has(t.entryId,)
      ) {
        t.reason = "group-excluded";
      }
    }

    const relevantEntries: (LoreRow & { matched_keys: number })[] = groupAdmission.admitted;

    // Budget ordering (TASK-context-budget-lore-prune-order): high-priority
    // entries compete for the budget first; ties break by matched-key
    // relevance (the count selective activation already computed), then keep
    // stable insertion order (position asc from the query — Array#sort is
    // stable, and selectWithinBudget's own importance sort is stable too, so
    // this order decides which entries survive the cap).
    relevantEntries.sort(
      (a, b,) =>
        b.priority - a.priority ||
        b.matched_keys - a.matched_keys ||
        a.insertion_order - b.insertion_order,
    );

    // Token-budget cap (TASK-ctx-lore-budget): the lore section was
    // historically never budgeted — a large lorebook could dominate the whole
    // window. Admit entries within the effective budget — the configured
    // budget (`prompt.loreTokenBudget`, clamped; default MAX_LORE_TOKENS)
    // scaled by the world's context-share ratio (`worlds.prompt_budget_ratio`,
    // theme-4 AC5; scale-then-clamp keeps the global ceiling) — via the
    // shared budget selector: constant entries are pinned (never dropped),
    // the rest compete by priority in the section's existing order.
    // The imported lorebook envelope (worlds.token_budget) caps the configured
    // section budget; it never raises it, so global defaults stay the ceiling.
    // Timeline foreshadowing + cross-story convergence (epic-timeline-system
    // lore-injection AC). Gathered BEFORE the budget pass so their tokens are
    // reserved inside the section budget (CM-lore-budget-overflow): lore
    // entries can never crowd the timeline lines out of the configured cap.
    // Pending steerings inject as audience-scoped foreshadowing on the chat's
    // branch; convergent world events surface sibling stories' consequences
    // while the caller's own story is excluded by getConvergentEvents.
    // Audience filtering reuses the lore gate; bracket sentinels survive the
    // wrapSection escape pass like [disputed].
    const promptCfg = ctx.config?.prompt;
    const timelineLines: string[] = [];
    if (chat.world_id) {
      const pending = await listPendingSteerings({
        db: ctx.db,
        worldId: chat.world_id,
        timelineId: chat.timeline_id ?? undefined,
        limit: promptCfg?.loreMaxSteerings ?? PROMPT_DEFAULTS.loreMaxSteerings,
      },);

      const visibleSteerings = pending.filter((row,) =>
        isLoreVisibleTo({ audienceScope: parseLoreScope(row.audience_scope,), }, identityWithLocation,)
      );

      const convergent = await getConvergentEvents({
        db: ctx.db,
        worldId: chat.world_id,
        excludeStoryId: chat.id,
        limit: promptCfg?.loreMaxConvergentEvents ?? PROMPT_DEFAULTS.loreMaxConvergentEvents,
      },);

      for (const row of visibleSteerings) { timelineLines.push(`[foreshadowing] ${row.description}`,); }
      for (const row of convergent) { timelineLines.push(`[sibling story] ${row.description}`,); }
    }

    const timelineTokens = timelineLines.reduce((sum, line,) => sum + estimateTokens(line,), 0,);

    // World bible (gap 1.1): worlds.description/lore admitted as a constant
    // block. Its tokens are reserved before selective admission so entries
    // compete only for what is left; the bible itself is pinned like a
    // constant entry (never dropped by the budget pass).
    const bibleParts = [loaded.worldDescription, loaded.worldLore,]
      .map((t,) => t?.trim())
      .filter((t,): t is string => Boolean(t,));

    const bibleText = bibleParts.join("\n\n",);
    const bibleTokens = bibleText ? estimateTokens(bibleText,) : 0;

    const sectionBudget = await resolveSectionBudget(ctx, "lore",);
    const envelopeBudget = loaded.tokenBudget;
    const maxTokens = envelopeBudget && envelopeBudget > 0 ? Math.min(sectionBudget, envelopeBudget,) : sectionBudget;
    // Reserve the timeline lines' tokens so total lore text stays within the
    // budget; entries get whatever is left. Pinned constants may still exceed
    // it by design - they are never dropped.
    const entryBudget = Math.max(0, maxTokens - timelineTokens - bibleTokens,);
    const budgeted = selectWithinBudget(
      Array.from(relevantEntries, (entry,) => ({
        entry,
        content: entry.content,
        confidence: 1,
        importance: entry.priority,
        pinned: Boolean(entry.constant,),
      }),),
      { maxTokens: entryBudget, },
    ).map((m,) => m.entry);

    // Final-outcome reclassification + surfacing: budget losers, then hand
    // the finished trace to the assembly sink (if any) and the debug log.
    const budgetedIds = new Set(budgeted.map((e,) => e.id),);
    for (const t of trace) {
      if (
        (t.reason === "admitted" || t.reason === "matched" || t.reason === "no-keys") && !budgetedIds.has(t.entryId,)
      ) {
        t.reason = "budget-dropped";
      }
    }

    if (ctx.loreTrace) { ctx.loreTrace.push(...trace,); }
    logLoreScanTrace(trace,);

    relevantEntries.length = 0;
    relevantEntries.push(...budgeted,);

    // Update activation timestamps for entries that were included.
    //
    // Two tables own lore rows: `actor_lore_entries` (per-character) and
    // `world_lore_entries` (per-world, lifecycle-aware). Each gets its
    // own timestamp columns, so the writes are split per row.
    //   - actor_lore_entries: `last_activated` (cooldown tracking only).
    //   - world_lore_entries: `last_activated` + `last_verified`
    //     (BUG-lore-lifecycle-fields-have-no-producers-… minimal producer:
    //     every world row seen in a prompt is now marked verified, which
    //     is the precondition for any future temporal-decay plumbing).
    //
    // Errors are swallowed: cooldown / verification tracking are
    // non-critical and must never fail prompt assembly.
    const now = new Date().toISOString();
    // Read-only assembly (budget advisor) must not stamp activation.
    for (const entry of ctx.params.readOnly ? [] : relevantEntries) {
      if (entry.cooldown_seconds <= 0) { continue; }
      // Try actor_lore_entries first
      const actorResult = await ctx.db
        .updateTable("actor_lore_entries",)
        .set({ last_activated: now, },)
        .where("id", "=", entry.id,)
        .executeTakeFirst();

      // If no rows affected, try world_lore_entries. Awaited (not floating) so
      // the write is sequenced with the actor-side update above and cannot
      // outlive prompt assembly.
      if (Number(actorResult.numUpdatedRows,) === 0) {
        try {
          await ctx.db
            .updateTable("world_lore_entries",)
            .set({ last_activated: now, last_verified: now, },)
            .where("id", "=", entry.id,)
            .execute();
        } catch {
          // Ignore errors - cooldown / verification tracking is non-critical
        }
      }
    }

    // Disputed entries (distortion_level >= cfg.distortion_cap OR `disputed`
    // column flagged) are wrapped in `<disputed>` so downstream consumers can
    // surface them with reduced trust. Non-disputed entries stay plain.
    const parts: string[] = [];
    if (bibleText) { parts.push(bibleText,); }
    const undisputedList: string[] = [];
    const disputedList: string[] = [];
    for (const entry of relevantEntries) {
      if (isLoreDisputed(entry, loaded.lifecycleConfig,)) { disputedList.push(entry.content,); }
      else { undisputedList.push(entry.content,); }
    }

    if (undisputedList.length > 0) { parts.push(undisputedList.join("\n\n",),); }
    if (disputedList.length > 0) {
      // Disputed entries are tagged with a bracket sentinel that survives
      // XML escaping (the outer `wrapSection("lore", …)` would mangle `<…>`
      // and `>…<`); `[disputed]` is plain text to the escape pass.
      const lines = disputedList.flatMap((c,) => [`[disputed] ${c}`,]);
      parts.push(lines.join("\n\n",),);
    }

    if (timelineLines.length > 0) { parts.push(timelineLines.join("\n",),); }

    const loreText = parts.join("\n\n",);
    return loreText ? [{ role: "system", content: wrapSection("lore", loreText,), },] : [];
  },
};

/** Cap on pending steerings injected as foreshadowing per prompt. */
export const MAX_PROMPT_STEERINGS = PROMPT_DEFAULTS.loreMaxSteerings;

/** Cap on sibling-story convergent events injected per prompt. */
export const MAX_CONVERGENT_EVENTS = PROMPT_DEFAULTS.loreMaxConvergentEvents;

/**
 * Default token budget for the admitted lore section (TASK-ctx-lore-budget).
 * Constant entries are pinned inside the cap; everything else competes by
 * priority. The RUNTIME cap is `prompt.loreTokenBudget` (clamped into bounds
 * by `clampPromptBudget`); this constant is only the unconfigured default
 * and the pin the budget fixture relies on.
 */
export const MAX_LORE_TOKENS = 1024;
