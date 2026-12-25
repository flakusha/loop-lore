// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Worktree GC sweep for `rsi_agent_worktrees`: collect rows named in `only`
 * (the finalize-immediate path) or idle past `idleMs` (default 24h, measured
 * on `last_active_at`). The hourly idle/oversize timer already lives in
 * `src/agent/cleanup.ts` — this sweep is the unit a boot composition can
 * schedule for finalize-driven and dry-run collection; it adds per-candidate
 * reasons, dry-run listing, and failure-continues semantics.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { safeJsonStringify, } from "../../utils";
import { parseExpiryMs, toDate, } from "../../utils/date";
import { NO_AGENT_TOKEN_DIGEST, recordAgentAction, type RecordAgentActionOptions, } from "../audit";
import type { RemoveWorktree, } from "./types";
import { gitWorktreeRemove, } from "./worktree";

/** Default idle threshold (`idleMs`). */
export const DEFAULT_GC_IDLE_MS = 24 * 60 * 60 * 1000;

/** One collected (or candidate) worktree. */
export interface GcCollected {
  worktreeId: string;
  path: string;
  /** Why the row was collected: "finalized" or the idle reason. */
  reason: string;
}

/** Audit sink matching `recordAgentAction`. */
export type RecordGcAction = (
  database: Kysely<DB>,
  options: RecordAgentActionOptions,
) => Promise<number | null>;

/** Options for {@link collectAgentWorktrees}. */
export interface CollectAgentWorktreesOptions {
  database: Kysely<DB>;
  cwd: string;
  removeWorktree?: RemoveWorktree;
  recordAction?: RecordGcAction;
  /** Injectable clock; idle age is measured against it. */
  now?: () => number;
  /** Idle threshold in ms (default 24h; a row at exactly `idleMs` is not yet idle). */
  idleMs?: number;
  /** List candidates only — no removal, tombstone or audit. */
  dryRun?: boolean;
  /** Collect these worktree ids immediately, regardless of idle age. */
  only?: string[];
}

/**
 * Sweep live (`removed_at IS NULL`) worktree rows: named ids collect
 * immediately, everything else after `idleMs` of inactivity. A failing
 * removal is audited as a failure and does not abort the sweep.
 * @param options - database, cwd and injectable remove/record/now seams
 * @returns collected (or candidate, in dry-run) worktrees
 * @throws {Error} when the candidate query or a tombstone write fails
 */
export async function collectAgentWorktrees(
  options: CollectAgentWorktreesOptions,
): Promise<GcCollected[]> {
  const remove = options.removeWorktree ?? gitWorktreeRemove;
  const recordAction = options.recordAction ?? recordAgentAction;
  const nowMs = options.now?.() ?? Date.now();
  const idleMs = options.idleMs ?? DEFAULT_GC_IDLE_MS;
  const only = new Set(options.only ?? [],);

  const rows = await options.database
    .selectFrom("rsi_agent_worktrees",)
    .select(["id", "path", "last_active_at",],)
    .where("removed_at", "is", null,)
    .execute();

  const candidates: Array<{ id: string; path: string; reason: string }> = [];
  for (const row of rows) {
    if (only.has(row.id,)) {
      candidates.push({ id: row.id, path: row.path, reason: "finalized", },);
      continue;
    }

    const lastMs = parseExpiryMs(row.last_active_at,);
    if (lastMs !== null && nowMs - lastMs > idleMs) {
      candidates.push({
        id: row.id,
        path: row.path,
        reason: `idle ${Math.round((nowMs - lastMs) / 60_000,)}min`,
      },);
    }
  }

  if (options.dryRun) {
    return candidates.map(({ id, path, reason, },) => ({ worktreeId: id, path, reason, }));
  }

  const collected: GcCollected[] = [];
  for (const candidate of candidates) {
    let removalOk = true;
    let failure = "";
    try {
      await remove({ cwd: options.cwd, path: candidate.path, },);
    } catch (error) {
      removalOk = false;
      failure = error instanceof Error ? error.message : String(error,);
    }

    if (removalOk) {
      await options.database
        .updateTable("rsi_agent_worktrees",)
        .set({ removed_at: toDate(nowMs,).toISOString(), },)
        .where("id", "=", candidate.id,)
        .execute();
    }

    const metadata = safeJsonStringify({ path: candidate.path, reason: candidate.reason, },);
    await recordAction(options.database, {
      tokenDigest: NO_AGENT_TOKEN_DIGEST,
      action: "worktree_gc",
      result: removalOk ? "removed" : "failure",
      worktreeId: candidate.id,
      metadata: metadata.ok ? metadata.value : null,
    },);

    collected.push({
      worktreeId: candidate.id,
      path: candidate.path,
      reason: removalOk ? candidate.reason : `removal failed: ${failure}`,
    },);
  }

  return collected;
}

/** Default sweep interval (hourly, matching the cleanup timer). */
export const DEFAULT_GC_INTERVAL_MS = 60 * 60 * 1000;

/** Options for {@link scheduleWorktreeGc}. */
export interface ScheduleWorktreeGcOptions extends CollectAgentWorktreesOptions {
  /** Sweep interval in ms (default {@link DEFAULT_GC_INTERVAL_MS}). */
  intervalMs?: number;
  /** Timer seam for tests; defaults to `setInterval`. */
  setIntervalFn?: (callback: () => void, ms: number,) => ReturnType<typeof setInterval>;
}

/**
 * Sweep worktrees on a timer: boot calls this next to the cleanup timer, and
 * the returned handle clears it at shutdown. A failed sweep logs and the
 * timer survives; the next tick retries.
 * @param options - the sweep options plus the interval/timer seams
 * @returns a stop handle that clears the timer
 */
export function scheduleWorktreeGc(options: ScheduleWorktreeGcOptions,): () => void {
  const { intervalMs = DEFAULT_GC_INTERVAL_MS, setIntervalFn = setInterval, ...sweep } = options;
  const timer = setIntervalFn(() => {
    void collectAgentWorktrees(sweep,).catch((error: unknown,) => {
      getLogger().warn("agent worktree GC sweep failed", { error: String(error,), },);
    },);
  }, intervalMs,);

  // Never keep the process alive just for the sweep.
  if (typeof timer === "object") { timer.unref(); }
  return () => clearInterval(timer,);
}
