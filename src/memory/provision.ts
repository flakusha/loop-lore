// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory Provision — Privacy-Aware Filtering and Injection
 *
 * Given a set of memories, a viewer, and context, determines which
 * memories should be injected into a prompt. Respects privacy levels,
 * shareability, scope, and token budget.
 *
 * Pure functions for the filtering logic; DB queries are in the service layer.
 */
import { spoilerMemoryRejection, type SpoilerScope, } from "../chat/spoiler-free";
import { estimateTokens, } from "../chat/token-utils";
import { PROMPT_DEFAULTS, } from "../config/sections/prompt";
import { NSFW_RATING_SEVERITY, type NSFWContentRating, } from "../schemas";
import { selectWithinBudget, } from "./budget";
import { canRecall, } from "./shareability";
import type { MemoryEntry, MemoryPrivacy, } from "./types";

// ─── Types ────────────────────────────────────────────────────

/** Context for memory provisioning. */
export interface ProvisionContext {
  /** Who is the viewer (the character whose perspective we're building). */
  viewerId: string;
  /** Who owns the memories being evaluated. */
  ownerId: string;
  /** Current chat ID. */
  chatId: string;
  /** Current world ID (null if not in a world). */
  worldId: string | null;
  /** All participant IDs in the current chat. */
  participantIds: string[];
  /** Timeline of the consuming chat ('prime' fallback). Timeline-scoped
   * memories must match it. Omitted — no timeline enforcement. */
  timelineId?: string;
  /** Viewer's world-state head version. Memories from later versions are withheld. */
  worldVersion?: number;
  /** Viewer's replay/swipe branch. Branch-bound memories from other branches
   * are withheld; branch-agnostic memories stay visible. */
  branchId?: string;
  /** Resolved spoiler-free branch scope (XG-36); absent/off = legacy behavior. */
  spoilerScope?: SpoilerScope;
  /** Party lineage of the consuming chat (chat + ancestor chain via
   * `chats.parent_chat_id`). Party-scoped memories must originate in one of
   * these chats. Omitted — party scope rejects without a lineage. */
  partyChatIds?: string[];
  /** Optional trust modifier for this viewer-owner pair (-1 to +1). */
  trustModifier?: number;
  /** Whether NSFW is enabled in the consuming chat (chat/world override
   * resolution). Omitted = no rating enforcement. */
  targetNsfwEnabled?: boolean;
  /** Effective content ceiling of the consuming chat (min of the viewing
   * actor rating and the chat setting). Omitted = no ceiling enforcement. */
  targetNsfwRating?: NSFWContentRating;
  /** Random function for deterministic testing. */
  randomFn?: () => number;
}

/** Result of memory provisioning. */
export interface ProvisionResult {
  /** Memories that passed all filters and should be injected. */
  accepted: MemoryEntry[];
  /** Memories that were rejected, with reasons. */
  rejected: { memory: MemoryEntry; reason: string }[];
  /** Total tokens consumed by accepted memories. */
  tokensUsed: number;
}

// ─── Core Provisioning ────────────────────────────────────────

/**
 * Filter and select memories for injection into a prompt.
 *
 * Applies filters in order:
 * 1. Scope filtering (character/world/general)
 * 2. Privacy filtering (public/shared/private/secret)
 * 3. Shareability evaluation (probability + trusted/blocked)
 * 4. Token budget enforcement
 * @param memories - All candidate memories
 * @param ctx - Provision context
 * @param maxTokens - Maximum tokens for memories (default: the prompt memory-budget config default)
 * @returns ProvisionResult with accepted and rejected memories
 */
export function provisionMemories(
  memories: MemoryEntry[],
  ctx: ProvisionContext,
  maxTokens = PROMPT_DEFAULTS.memoryTokenBudget,
): ProvisionResult {
  const rejected: { memory: MemoryEntry; reason: string }[] = [];
  const accepted: MemoryEntry[] = [];

  for (const memory of memories) {
    const rejection = evaluateMemory(memory, ctx,);
    if (rejection) {
      rejected.push({ memory, reason: rejection, },);
      continue;
    }

    accepted.push(memory,);
  }

  // Apply token budget
  const withinBudget = selectWithinBudget(accepted, { maxTokens, respectPins: true, },);
  let tokensUsed = 0;
  for (const m of withinBudget) { tokensUsed += estimateTokens(m.content,); }

  // Track rejected-by-budget
  const acceptedIds = new Set(Array.from(withinBudget, (m,) => m.id,),);
  for (const memory of accepted) {
    if (!acceptedIds.has(memory.id,)) {
      rejected.push({ memory, reason: "budget_exceeded", },);
    }
  }

  return { accepted: withinBudget, rejected, tokensUsed, };
}

// ─── Single Memory Evaluation ─────────────────────────────────

/**
 * Evaluate a single memory against the provision context.
 * @param memory
 * @param ctx
 * @returns Rejection reason string, or null if memory should be accepted
 */
function evaluateMemory(
  memory: MemoryEntry,
  ctx: ProvisionContext,
): string | null {
  const privacy = memory.privacy ?? "shared";

  // Shareability overrides privacy for secrets, never their spatial scope.
  // Same shared predicate as retrieval-time semantic recall (no drift).
  const sharedSecret = privacy === "secret" && canRecall(memory, ctx.viewerId, ctx.participantIds,);
  if (privacy === "secret" && !sharedSecret) { return "privacy:secret_not_shared"; }

  const scopeRejection = checkScope(memory, ctx, privacy, sharedSecret,);
  if (scopeRejection) { return scopeRejection; }

  // Snapshot restore: never inject a fact from the viewer's future, or a
  // memory bound to a different replay branch.
  if (ctx.worldVersion !== undefined && (memory.worldVersion ?? 0) > ctx.worldVersion) {
    return "snapshot:world_version_in_future";
  }

  if (ctx.branchId !== undefined && memory.branchId !== undefined && memory.branchId !== ctx.branchId) {
    return "snapshot:branch_mismatch";
  }

  // Spoiler-free read rule (XG-36): active-branch-only evidence wins over the
  // legacy snapshot branch check when enabled; reasons stay explicit.
  const spoilerRejection = spoilerMemoryRejection(memory, ctx.spoilerScope,);
  if (spoilerRejection) { return spoilerRejection; }

  // Rating isolation: a memory formed in an NSFW chat never injects into an
  // SFW one, and the source rating may not exceed the consuming ceiling.
  // Legacy memories carry no stamp and stay injectable everywhere.
  if (memory.sourceNsfwEnabled === true && ctx.targetNsfwEnabled === false) {
    return "rating:nsfw_memory_in_sfw_chat";
  }

  if (memory.sourceNsfwRating !== undefined && ctx.targetNsfwRating !== undefined) {
    if (NSFW_RATING_SEVERITY[memory.sourceNsfwRating] > NSFW_RATING_SEVERITY[ctx.targetNsfwRating]) {
      return "rating:source_exceeds_target";
    }
  }

  return privacy === "secret" ? null : checkPrivacy(memory, ctx,);
}

// ─── Scope Filtering ──────────────────────────────────────────

/**
 * Assert a memory promoted from an assistant-role message kept its marking:
 * scope `assistant` with `shared` privacy. `checkScope` admits every
 * assistant-scope memory unconditionally, so a row that drifted to another
 * scope would either leak or vanish — the assertion turns that drift into a
 * loud failure at the promotion boundary instead.
 * @param memory - the scope/privacy marking about to be stored or read back
 * @throws {Error} when the marking drifted from `assistant`/`shared`
 */
export function assertAssistantScopeMarking(
  memory: { scope: string; privacy: string },
): void {
  if (memory.scope !== "assistant" || memory.privacy !== "shared") {
    throw new Error(
      `assistant-scope promotion drift: scope=${memory.scope} privacy=${memory.privacy} — promoted assistant memories must stay assistant/shared`,
    );
  }
}

/**
 * Check if a memory's scope allows it in this context.
 *
 * Rules (epic-memory-propagation):
 * - `character`: owner sees own; shared/public visible to all
 * - `world`: must be in the same world
 * - `assistant`: visible to all users
 * - `party`: must originate in the consuming chat's party lineage
 * - `timeline`: must be bound to the consuming chat's timeline
 * - `harness`: must be bound to the consuming chat (`source_chat_id` ===
 *   `chatId`); never leaks into unrelated chats
 * @param memory
 * @param ctx
 * @param privacy
 * @param sharedSecret - trusted secret share; waives character ownership only
 * @returns Rejection reason, or null if scope is valid
 */
function checkScope(
  memory: MemoryEntry,
  ctx: ProvisionContext,
  privacy: MemoryPrivacy,
  sharedSecret = false,
): string | null {
  switch (memory.scope) {
    case "character": {
      if (memory.actorId === ctx.viewerId || privacy === "public" || sharedSecret) { return null; }
      return "scope:character_not_owner";
    }

    case "world": {
      if (!ctx.worldId || memory.worldId !== ctx.worldId) { return "scope:world_mismatch"; }
      return null;
    }

    case "assistant": {
      return null;
    }

    case "party": {
      if (memory.sourceChatId && ctx.partyChatIds?.includes(memory.sourceChatId,) === true) {
        return null;
      }

      return "scope:party_mismatch";
    }

    case "timeline": {
      if (ctx.timelineId !== undefined && memory.timelineId === ctx.timelineId) { return null; }
      return "scope:timeline_mismatch";
    }

    case "harness": {
      if (memory.sourceChatId && memory.sourceChatId === ctx.chatId) { return null; }
      return "scope:harness_mismatch";
    }

    default: {
      return "scope:unknown";
    }
  }
}

// ─── Privacy Filtering ────────────────────────────────────────

/**
 * Check if a memory's privacy level allows it to be shared with the viewer.
 *
 * Note: secret memories are handled by evaluateMemory before this is called.
 * Only public, shared, and private reach here.
 * @param memory
 * @param ctx
 * @returns Rejection reason, or null if privacy allows sharing
 */
function checkPrivacy(
  memory: MemoryEntry,
  ctx: ProvisionContext,
): string | null {
  const privacy = memory.privacy ?? "shared";

  if (privacy !== "public" && privacy !== "shared" && privacy !== "private") {
    return "privacy:unknown";
  }

  if (!canRecall(memory, ctx.viewerId, ctx.participantIds,)) {
    return privacy === "private" ? "privacy:private_not_owner" : "privacy:shareability_withheld";
  }

  return null;
}
