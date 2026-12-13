// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Concurrency + disk caps for agent-owned worktrees. */
import type { Kysely, } from "kysely";
import fsp from "node:fs/promises";
import { join, } from "node:path";
import type { DB, } from "../../db/schema";

export const MAX_WORKTREES_PER_TOKEN = 5;
export const MAX_WORKTREES_GLOBAL = 10;
export const MAX_WORKTREE_BYTES = 500 * 1024 * 1024;

export interface SandboxDecision {
  allowed: boolean;
  reason?: string;
}

/** Count live rows only — `removed_at` is the tombstone, not a DELETE. */
export async function checkWorktreeCapacity(
  database: Kysely<DB>,
  tokenId: string,
): Promise<SandboxDecision> {
  const active = await database
    .selectFrom("rsi_agent_worktrees",)
    .select(["token_id",],)
    .where("removed_at", "is", null,)
    .execute();

  if (active.filter((row,) => row.token_id === tokenId).length >= MAX_WORKTREES_PER_TOKEN) {
    return { allowed: false, reason: "per-token worktree limit reached", };
  }

  if (active.length >= MAX_WORKTREES_GLOBAL) {
    return { allowed: false, reason: "global worktree limit reached", };
  }

  return { allowed: true, };
}

/**
 * Recursive byte count. Symlinks are skipped (isDirectory/isFile are false),
 * so a symlink loop cannot spin forever. When `budgetBytes` is given, the
 * walk stops descending/stat-ing as soon as the running total exceeds it
 * and returns the over-budget total (an exact count past the cap is not
 * needed by the only production caller).
 */
export async function measureDirectoryBytes(path: string, budgetBytes?: number,): Promise<number> {
  const budget = budgetBytes !== undefined && Number.isFinite(budgetBytes,) && budgetBytes >= 0
    ? budgetBytes
    : Number.POSITIVE_INFINITY;

  const state = { total: 0, };
  await walkDirectory(path, budget, state,);
  return state.total;
}

async function walkDirectory(path: string, budget: number, state: { total: number },): Promise<void> {
  if (state.total > budget) { return; }
  let entries;
  try {
    entries = await fsp.readdir(path, { withFileTypes: true, },);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (state.total > budget) { return; }
    const full = join(path, entry.name,);
    if (entry.isDirectory()) {
      await walkDirectory(full, budget, state,);
    } else if (entry.isFile()) {
      try {
        state.total += (await fsp.stat(full,)).size;
      } catch {
        // file vanished mid-walk — ignore
      }
    }
  }
}
