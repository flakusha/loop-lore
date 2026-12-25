// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory Shareability Evaluation
 *
 * Determines whether a memory should be revealed to a viewer based on:
 * - Privacy level (public/shared/private/secret)
 * - Shareability config (probability, trusted/blocked actors)
 * - Relationship context (trust level between characters)
 *
 * Pure functions — no DB access.
 */
import { safeJsonParse, } from "../utils";
import type { MemoryPrivacy, } from "./types";

/** Parsed shareability configuration from DB JSON. */
export interface ShareabilityConfig {
  /** Base probability of sharing (0-1). */
  shareProbability: number;
  /** Character IDs that ALWAYS see this memory. */
  trustedActorIds: string[];
  /** Character IDs that NEVER see this memory. */
  blockedActorIds: string[];
}

/** Default shareability: shared memory, 50% probability, no restrictions. */
const DEFAULT_CONFIG: ShareabilityConfig = {
  shareProbability: 0.5,
  trustedActorIds: [],
  blockedActorIds: [],
};

// ─── Privacy Checks ───────────────────────────────────────────

/**
 * Check if a memory is visible to a viewer given its privacy level.
 *
 * Rules:
 * - `public`: always visible
 * - `shared`: visible to chat participants (caller must check participation separately)
 * - `private`: visible only if viewer === owner
 * - `secret`: visible only if viewer is owner or in trusted list
 * @param privacy - Memory privacy level
 * @param ownerId - Who owns this memory (actor_id)
 * @param viewerId - Who is trying to see it
 * @param trustedActorIds - For secret memories: who is trusted
 * @returns True if the memory is visible
 */
export function isMemoryVisible(
  privacy: MemoryPrivacy,
  ownerId: string,
  viewerId: string,
  trustedActorIds: string[] = [],
): boolean {
  switch (privacy) {
    case "public": {
      return true;
    }

    case "shared": {
      return true;
    }

    case "private": {
      return ownerId === viewerId;
    }

    case "secret": {
      return ownerId === viewerId || trustedActorIds.includes(viewerId,);
    }
  }
}

// ─── Shareability Evaluation ──────────────────────────────────

/**
 * Parse a shareability JSON string from the database.
 * @param json - Raw JSON string from shareability column
 * @returns Parsed config, or defaults if null/invalid
 */
export function parseShareability(json: string | null,): ShareabilityConfig {
  if (!json) { return DEFAULT_CONFIG; }
  const result = safeJsonParse<Partial<ShareabilityConfig>>(json,);
  if (!result.ok) { return DEFAULT_CONFIG; }
  const parsed = result.value;
  return {
    shareProbability: clampProbability(parsed.shareProbability ?? DEFAULT_CONFIG.shareProbability,),
    trustedActorIds: Array.isArray(parsed.trustedActorIds,) ? parsed.trustedActorIds : [],
    blockedActorIds: Array.isArray(parsed.blockedActorIds,) ? parsed.blockedActorIds : [],
  };
}

/**
 * Evaluate whether a memory should be shared with a viewer.
 *
 * Decision flow:
 * 1. If viewer is blocked → never share
 * 2. If viewer is trusted → always share
 * 3. Apply privacy rules
 * 4. Apply probability check
 * @param params - Evaluation parameters
 * @param params.privacy
 * @param params.ownerId
 * @param params.viewerId
 * @param params.shareability
 * @param params.trustModifier
 * @param params.randomFn
 * @returns Decision: "share" | "withhold"
 */
export function evaluateShareability(params: {
  privacy: MemoryPrivacy;
  ownerId: string;
  viewerId: string;
  shareability: ShareabilityConfig;
  /** Optional trust modifier (-1 to +1) based on relationship. Default: 0. */
  trustModifier?: number;
  /** Random seed for deterministic testing. If omitted, uses Math.random(). */
  randomFn?: () => number;
},): "share" | "withhold" {
  const { privacy, ownerId, viewerId, shareability, trustModifier = 0, randomFn, } = params;

  // 0. Owner always sees their own memories
  if (ownerId === viewerId) { return "share"; }

  // 1. Blocked → withhold
  if (shareability.blockedActorIds.includes(viewerId,)) {
    return "withhold";
  }

  // 2. Trusted → share
  if (shareability.trustedActorIds.includes(viewerId,)) {
    return "share";
  }

  // 3. Privacy check
  if (!isMemoryVisible(privacy, ownerId, viewerId, shareability.trustedActorIds,)) {
    return "withhold";
  }

  // 4. Probability check
  const effectiveProbability = clampProbability(shareability.shareProbability + trustModifier,);
  const roll = randomFn ? randomFn() : Math.random();
  return roll <= effectiveProbability ? "share" : "withhold";
}

// ─── Retrieval ACL ────────────────────────────────────────────

/** Minimal memory shape read by the shared provision/recall ACL predicate. */
export interface RecallableMemory {
  actorId?: string | null;
  userId?: string | null;
  scope?: string | null;
  privacy?: MemoryPrivacy | null;
  shareability?: string | null;
}

/**
 * Single shared ACL predicate for memory recall: the prompt-time provision
 * gate and retrieval-time semantic recall both route through this so the two
 * layers cannot drift.
 *
 * Rules:
 * - Owner always sees their own memory.
 * - Explicit shareability block withholds the memory from a co-participant.
 * - Privacy rules via `isMemoryVisible` (public/shared/private/secret).
 * - Character-scope non-public memories stay owner-only (matches scope check).
 * - Shared memories of non-character scopes require viewer participation.
 *
 * Legacy rows with null/invalid `shareability` parse to DEFAULT_CONFIG (no
 * blocked/trusted actors) and keep current recall behavior — the compat choice
 * avoids dropping recall for existing chats. The strict-mode upgrade path is
 * an opt-in that denies null shareability instead of defaulting.
 * @param memory - memory row (or MemoryEntry) being recalled
 * @param viewerId - actor attempting recall
 * @param participantIds - chat participants (for shared-memory membership)
 * @returns whether the viewer may recall this memory
 */
export function canRecall(
  memory: RecallableMemory,
  viewerId: string,
  participantIds: readonly string[] = [],
): boolean {
  const ownerId = memory.actorId ?? memory.userId ?? "";
  if (viewerId === ownerId) { return true; }
  const privacy = memory.privacy ?? "shared";
  const scope = memory.scope ?? "character";
  // ponytail: legacy null shareability uses DEFAULT_CONFIG (no block/trust);
  // strict mode would deny null when a chat opts in.
  const shareability = parseShareability(memory.shareability ?? null,);
  if (shareability.blockedActorIds.includes(viewerId,)) { return false; }
  if (!isMemoryVisible(privacy, ownerId, viewerId, shareability.trustedActorIds,)) { return false; }
  if (scope === "character" && privacy !== "public" && privacy !== "secret") { return false; }
  if (privacy === "shared" && scope !== "assistant" && !participantIds.includes(viewerId,)) {
    return false;
  }

  return true;
}

// ─── Helpers ───────────────────────────────────────────────────

/**
 * @param v
 */
function clampProbability(v: number,): number {
  return Math.max(0, Math.min(1, v,),);
}
