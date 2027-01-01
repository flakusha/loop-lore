// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * In-process per-chat single-flight guard for group-chat cascade chains.
 *
 * R32 / D10 default: one process (single server instance). `activeChains`
 * maps a chatId to the count of in-flight cascade triggers belonging to its
 * active chain. Only top-level triggers (`depth === 0`) acquire; a duplicate
 * top-level trigger for a chat with an active chain is skipped (debug log)
 * instead of queued. Nested triggers (`depth > 0`) always run and hold a
 * reference on the chat's entry until they settle: the non-story post-store
 * cascade spawns its recursive trigger fire-and-forget, so the parent
 * `triggerGroupCascade` can return while the child cascade is still running.
 * The entry is removed when the last trigger in the chain finishes.
 */
import { getLogger, } from "../../logger";

/** Options for {@link runWithCascadeLock}. */
export interface CascadeLockOpts {
  chatId: string;
  /** Cascade depth: 0 = top-level trigger, > 0 = recursive trigger. */
  depth: number;
  /** Cascade work to run while the chat's chain entry is held. */
  fn: () => Promise<void>;
}

/** chatId -> count of in-flight triggers belonging to the active chain. */
const activeChains = new Map<string, number>();

/**
 * Whether a cascade chain is currently active for a chat.
 * @param chatId - Chat to inspect.
 * @returns True while any trigger of the chat's active chain is running.
 */
export function isCascadeActive(chatId: string,): boolean {
  return activeChains.has(chatId,);
}

/**
 * Run a group-cascade trigger under the per-chat single-flight guard.
 * @param opts - Chat id, cascade depth, and work to run.
 * @returns True when `fn` ran; false when a duplicate top-level trigger was skipped.
 * @throws Rethrows any error from `fn` after releasing the chat's entry.
 */
export async function runWithCascadeLock(opts: CascadeLockOpts,): Promise<boolean> {
  const { chatId, depth, fn, } = opts;
  if (depth === 0 && activeChains.has(chatId,)) {
    getLogger().child({ module: "auto-gen-cascade-lock", },).debug(
      "cascade already active for chat; skipping duplicate top-level trigger",
      { chatId, },
    );

    return false;
  }

  activeChains.set(chatId, (activeChains.get(chatId,) ?? 0) + 1,);
  try {
    await fn();
    return true;
  } finally {
    const remaining = (activeChains.get(chatId,) ?? 1) - 1;
    if (remaining <= 0) {
      activeChains.delete(chatId,);
    } else {
      activeChains.set(chatId, remaining,);
    }
  }
}
