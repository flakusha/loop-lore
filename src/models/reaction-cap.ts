// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Anti-gaming reaction aggregation: one account is one voice.
 *
 * Reactions arrive as (model subject, message, user). Grouping keeps the
 * per-account shape so a single user's reactions can be capped, and the
 * promotion gate refuses a grade that only one account moved.
 */
import { MAX_REACTOR_SHARE, MIN_DISTINCT_REACTORS, } from "./reaction-score";

/** Capped reaction evidence for one model subject. */
export interface CappedReactions {
  /** Positive messages after the per-account cap. */
  reacted: number;
  /** Accounts that reacted positively at least once. */
  distinct: number;
  /** Largest single account's share of `reacted` (0 when nothing counted). */
  maxShare: number;
}

/** Per-account message counts from grouped positive reactions. */
export function userMessageCounts(byUser: ReadonlyMap<string, Set<string>> | undefined,): Map<string, number> {
  return new Map([...(byUser ?? new Map<string, Set<string>>()),].map(([user, messages,],) => [user, messages.size,]),);
}

/**
 * Group positively reacted messages by model subject, then by account.
 * @param rows - positive reaction rows
 */
export function groupPositiveReactions(
  rows: readonly { provider: string | null; model_id: string | null; message_id: string; user_id: string }[],
): Map<string, Map<string, Set<string>>> {
  const byModel = new Map<string, Map<string, Set<string>>>();
  for (const row of rows) {
    if (row.provider === null || row.model_id === null) { continue; }
    const key = `${row.provider}|${row.model_id}`;
    let byUser = byModel.get(key,);
    if (!byUser) {
      byUser = new Map<string, Set<string>>();
      byModel.set(key, byUser,);
    }

    let messages = byUser.get(row.user_id,);
    if (!messages) {
      messages = new Set<string>();
      byUser.set(row.user_id, messages,);
    }

    messages.add(row.message_id,);
  }

  return byModel;
}

/**
 * Cap each account's contribution at {@link MAX_REACTOR_SHARE} of the counted
 * messages, redistributing iteratively until the largest share fits.
 * @param perUser - positively reacted message counts by account
 */
export function cappedReactions(perUser: ReadonlyMap<string, number>,): CappedReactions {
  let cap = Number.POSITIVE_INFINITY;
  let reacted = [...perUser.values(),].reduce((sum, count,) => sum + count, 0,);
  let largest = Math.max(0, ...perUser.values(),);
  while (reacted > 0 && largest > MAX_REACTOR_SHARE * reacted) {
    const next = Math.max(1, Math.floor(MAX_REACTOR_SHARE * reacted,),);
    if (next === cap) { break; }
    cap = next;
    reacted = 0;
    largest = 0;
    for (const count of perUser.values()) {
      const contribution = Math.min(count, cap,);
      reacted += contribution;
      largest = Math.max(largest, contribution,);
    }
  }

  return { reacted, distinct: perUser.size, maxShare: reacted === 0 ? 0 : largest / reacted, };
}

/**
 * Share/distinct meta plus the promotion gate for one reaction grade.
 * @param tally - capped evidence
 * @param scorePublished - whether the sample floor alone allows publication
 */
export function antiGamingMeta(tally: CappedReactions, scorePublished: boolean,): Record<string, unknown> {
  return {
    reacted_messages: tally.reacted,
    distinct_reactors: tally.distinct,
    max_user_share: tally.maxShare,
    max_user_share_cap: MAX_REACTOR_SHARE,
    published: scorePublished && tally.distinct >= MIN_DISTINCT_REACTORS,
  };
}
