// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Hook — keyword + (optional) LLM classifier; gates post-LLM
 * character output against policy.
 *
 * Bug-fix history (see `fix-nsfw-gate-correctness` worktree):
 *   - ccb8879 — gate was originally run AFTER callLlm. Pre-LLM gating is
 *     wired at the orchestrator (`src/generation/auto-gen/auto-generation.ts`).
 *     This hook now serves as defense-in-depth: it scans LLM output before
 *     storage and can still block / suppress.
 *   - da08f1b — bare `catch{}` around `getEffectiveNsfw` was fail-open.
 *     Now any DB error logs an `admin_emergency_block` decision and returns
 *     suppressContent; the content path is closed on failure.
 *   - da08f1b — the `length > 20` short-circuit in `canHandle` was a trivial
 *     evasion (NSFW keywords under 20 chars bypassed the gate). Short content
 *     still passes `canHandle` as long as NSFW is allowed; the scan inside
 *     `execute` is unbounded.
 *   - 9575d31 — every gate decision now flows through `logNsfwEvent` so the
 *     audit log carries the action bucket + severity reason. Attribution uses
 *     the authenticated user (`context.userId`) for `performedBy`; the
 *     character remains `targetUserId` (this is the character the gate
 *     decided about — a follow-up column would be cleaner but is out of
 *     scope for this fix).
 *   - fail-open-1218 — the da08f1b fail-closed policy is narrowed back to
 *     fail-open for INFRASTRUCTURE failures only: a DB error now logs and
 *     audits `verdict_unavailable` and lets the content through, matching
 *     the pre-generation consent gate (`src/routes/messages/guards.ts`).
 *     Content decisions stay fail-closed (unknown ratings map to
 *     NSFW_EXTREME in `nsfw-rating.ts`).
 */
import { callAux, } from "../../aux-pipeline";
import { getLogger, } from "../../logger";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import { logGateDecision, } from "./nsfw-hook-log";
import type { HookContext, HookEventType, HookHandler, HookResult, } from "./types";

import { detectNsfwLevel, detectNsfwWithLlm, type NsfwLevel, } from "./nsfw-classifier";
import { isAllowed, } from "./nsfw-rating";

/**
 * Detection-level severity for the LLM-escalation comparison.
 * `none` = no detection (severity 0); higher = more severe.
 * Distinct from NSFW_RATING_SEVERITY (enforcement ratings, where unknown
 * values fail closed to EXTREME).
 */
const NSFW_LEVEL_SEVERITY: Record<NsfwLevel, number> = {
  none: 0,
  mild: 1,
  moderate: 2,
  intense: 3,
  extreme: 4,
};

/** */
export interface NsfwHookDeps {
  /** LLM rating runner; injectable for tests. Defaults to the AUX pipeline. */
  callAux: typeof callAux;
  /** Moderation service; injectable for tests. Defaults to per-context DB construction. */
  modService?: NsfwModerationService;
}

/** */
export class NsfwHook implements HookHandler {
  readonly name = "nsfw";

  readonly eventTypes: HookEventType[] = ["nsfw_gate", "privacy_check",];

  private modService: NsfwModerationService | null = null;

  private readonly callAuxFn: typeof callAux;

  private readonly injectedModService: NsfwModerationService | null = null;

  /**
   * @param deps
   */
  constructor(deps?: Partial<NsfwHookDeps>,) {
    this.callAuxFn = deps?.callAux ?? callAux;
    this.injectedModService = deps?.modService ?? null;
  }

  /**
   * @param _content
   * @param _context
   * @returns True only when the effective config allows NSFW content.
   */
  async canHandle(_content: string, _context: HookContext,): Promise<boolean> {
    // No length bypass: short content can carry NSFW tokens. canHandle only
    // answers "is this hook applicable?" — it gates on the global toggle.
    return _context.nsfwConfig.allowNsfw;
  }

  /**
   * @param _content
   * @param _context
   * @returns An nsfw_gate event with the detected level and whether content was blocked; unhandled when the content is SFW.
   */
  async execute(_content: string, _context: HookContext,): Promise<HookResult> {
    const log = getLogger();
    log.debug("nsfw-hook: checking content against policy", { policy: _context.nsfwPolicy, },);

    // Resolve effective NSFW setting (per-chat > per-world > user pref).
    // DB error → fail open + audit `verdict_unavailable` (infrastructure
    // failure, not a content verdict; mirrors the consent gate).
    let effectiveSource = "user_preference";
    try {
      const svc = this.getModService(_context,);
      const effective = await svc.getEffectiveNsfw(_context.chatId, _context.userId,);
      effectiveSource = effective.source;
      if (!effective.enabled) {
        log.debug("nsfw-hook: NSFW disabled by override", { source: effective.source, },);
        await logGateDecision(_context, "blocked", "user_override_disabled", { source: effective.source, },);
        return {
          handled: true,
          eventType: "nsfw_gate",
          data: {
            nsfwLevel: "blocked_by_override",
            blocked: true,
            source: effective.source,
            actorId: _context.actorId,
            chatId: _context.chatId,
          },
          suppressContent: true,
          reason: `NSFW disabled by ${effective.source}`,
        };
      }
    } catch (error) {
      // Infrastructure failure (DB unavailable / query failed), not a content
      // decision: fail open like the pre-generation consent gate, but never
      // silently - the error is logged and `verdict_unavailable` is audited.
      log.error(
        "nsfw-hook: effective-NSFW lookup failed; failing open",
        error instanceof Error ? error : new Error(String(error,),),
      );

      await logGateDecision(_context, "allowed", "verdict_unavailable", {
        error: String(error,),
      },);

      return {
        handled: true,
        eventType: "nsfw_gate",
        data: {
          nsfwLevel: "verdict_unavailable",
          blocked: false,
          allowed: true,
          actorId: _context.actorId,
          chatId: _context.chatId,
        },
        reason: "NSFW gate lookup failed; content allowed (verdict unavailable).",
      };
    }

    // Keyword detection is deterministic and fast; run it first.
    let nsfwLevel = detectNsfwLevel(_content,);

    // LLM classifier is the safety filter for the extreme tier the keyword pass
    // cannot name; let it escalate, keeping the more severe of the two ratings.
    if (_context.nsfwConfig.useLlmClassifier) {
      const llmLevel = await detectNsfwWithLlm(_content, _context, this.callAuxFn,);
      // Compare detection *levels* (not enforcement ratings): "none" means no
      // detection (severity 0). The levelToRating() default maps unknown values
      // to NSFW_EXTREME for fail-closed enforcement, which would make the LLM
      // appear less severe than keyword-clean ("none") content and suppress it.
      if (NSFW_LEVEL_SEVERITY[llmLevel] > NSFW_LEVEL_SEVERITY[nsfwLevel]) {
        nsfwLevel = llmLevel;
      }
    }

    if (nsfwLevel === "none") {
      // SFW content: audit "allowed" with no severity bucket so the log shows
      // the hook saw it and chose to pass through.
      await logGateDecision(_context, "allowed", "explicit_content_detected", { level: "none", },);
      return { handled: false, eventType: "nsfw_gate", data: { actorId: _context.actorId, chatId: _context.chatId, }, };
    }

    const allowed = isAllowed(nsfwLevel, _context,);
    const reason = allowed ? "explicit_content_detected" : "rating_exceeded";
    await logGateDecision(_context, allowed ? "allowed" : "blocked", reason, {
      level: nsfwLevel,
      effectiveSource,
    },);

    if (!allowed) {
      log.warn("nsfw-hook: content blocked by policy gate", { nsfwLevel, policy: _context.nsfwPolicy, },);
      await this.recordAudit(_context, nsfwLevel, false,);
      return {
        handled: true,
        eventType: "nsfw_gate",
        data: { nsfwLevel, blocked: true, actorId: _context.actorId, chatId: _context.chatId, },
        suppressContent: true,
        reason: `Content level "${nsfwLevel}" exceeds policy "${_context.nsfwPolicy}"`,
      };
    }

    await this.recordAudit(_context, nsfwLevel, true,);
    return {
      handled: true,
      eventType: "nsfw_gate",
      data: { nsfwLevel, allowed: true, actorId: _context.actorId, chatId: _context.chatId, },
    };
  }

  /**
   * @param context
   */
  private getModService(context: HookContext,): NsfwModerationService {
    if (this.injectedModService) {
      return this.injectedModService;
    }

    if (!this.modService) {
      this.modService = new NsfwModerationService(context.db,);
    }

    return this.modService;
  }

  /**
   * Moderation audit (separate from `logNsfwEvent`) — recorded into
   * `moderation_actions` so admin review flows see NSFW gate outcomes.
   * Attribution: `performedBy` is the authenticated user (was hard-coded
   * "system" — see 9575d31).
   * @param context
   * @param nsfwLevel
   * @param allowed
   */
  private async recordAudit(context: HookContext, nsfwLevel: string, allowed: boolean,): Promise<void> {
    try {
      const svc = this.getModService(context,);
      await svc.recordAction({
        actionType: allowed ? "nsfw_detected" : "nsfw_blocked",
        targetUserId: context.actorId,
        performedBy: context.userId ?? "system",
        reason: `NSFW ${allowed ? "detected" : "blocked"}: level "${nsfwLevel}" ${
          allowed ? "within" : "exceeds"
        } policy "${context.nsfwPolicy}"`,
        scope: "chat",
        scopeId: context.chatId,
      },);
    } catch (error) {
      getLogger().warn("nsfw-hook: failed to record audit log", { error: String(error,), },);
    }
  }
}
