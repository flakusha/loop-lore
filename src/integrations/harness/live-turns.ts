// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * live-turns.ts — the process-wide registry of in-flight DIRECT harness
 * turns (TASK-harness-turn-cancel), keyed by turn id.
 *
 * A direct `/harness` dispatch runs outside the turn queue, so the queue's
 * own cancel seam never sees it. This registry is the direct path's handle:
 * dispatch registers one entry per turn (reusing the shared neutral
 * in-flight contract from `src/async/in-flight-registry` — the same abort +
 * child fan-out the queue interrupts through, no second cancellation
 * subsystem) and unregisters it when the turn settles. The cancel route
 * signals the entry; the adapter's `session/cancel` makes the prompt resolve
 * with stopReason `cancelled`, and the ordinary dispatch tail records the
 * run/call rows, the exec log and the `harness-turn-end` frame — cancel
 * itself writes no bookkeeping rows, so nothing can orphan.
 */

import type { Kysely, } from "kysely";
import {
  createInFlightEntry,
  type InFlightEntry,
  interruptEntry,
  registerChild,
} from "../../async/in-flight-registry";
import type { DB, } from "../../db/schema";
import { isAdminRole, resolveUserRole, } from "../../users/roles";
import { asError, } from "../../utils";
import type { HarnessAdapterFactory, } from "./adapter-types";
import { resolveThreadBinding, } from "./thread-binding";

/** One direct turn in flight on this instance, keyed by its turn id. */
export interface LiveHarnessTurn {
  /** Turn id (`turnKey`) — the cancel route's key. */
  turnId: string;
  /** Chat the turn's rows land in. */
  chatId: string;
  /** Authenticated user the turn runs under. */
  userId: string | null;
  /** Actor the turn's rows are attributed to (thread-binding cascade input). */
  actorId: string;
  /** Caller's profile name (may be the `default` alias until resolved). */
  profile: string;
  /** Selector-resolved profile, set when the first candidate is attempted. */
  resolvedProfile: string | undefined;
  /** Shared in-flight entry: abort signal plus registered child sessions. */
  entry: InFlightEntry;
  /** Cancel the shared per-profile connection (no factory child registered). */
  cancelShared: () => Promise<void> | void;
  /** Bounded cancel metadata stored by the accepted cancel, when supplied. */
  cancelMeta?: HarnessTurnCancelMeta;
}

/** Bounded cancel metadata forwarded from the cancel route (128 chars/field). */
export interface HarnessTurnCancelMeta {
  reason?: string;
  source?: string;
  detail?: string;
}

/** The outcome of a direct-turn cancel attempt — a Result, not a throw. */
export type HarnessTurnCancelOutcome =
  | { ok: true; state: "cancelled" }
  | { ok: true; state: "already-finished" }
  | { ok: false; state: "not-found"; reason: string }
  | { ok: false; state: "forbidden"; reason: string }
  | { ok: false; state: "not-cancellable"; reason: string };

const liveTurns = new Map<string, LiveHarnessTurn>();
const DEFAULT_CANCEL_REASON = "cancelled by caller";
const CANCEL_META_MAX_CHARS = 128;

/** Truncate one cancel metadata field; empty/missing values stay absent. */
function boundCancelText(value: string | undefined,): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0) { return undefined; }
  return value.slice(0, CANCEL_META_MAX_CHARS,);
}

/** Collect bounded cancel metadata; undefined when no field was supplied. */
function cancelMetaFromInput(input: {
  reason?: string;
  source?: string;
  detail?: string;
},): HarnessTurnCancelMeta | undefined {
  const meta: HarnessTurnCancelMeta = {};
  const reason = boundCancelText(input.reason,);
  const source = boundCancelText(input.source,);
  const detail = boundCancelText(input.detail,);
  if (reason !== undefined) { meta.reason = reason; }
  if (source !== undefined) { meta.source = source; }
  if (detail !== undefined) { meta.detail = detail; }
  return Object.keys(meta,).length > 0 ? meta : undefined;
}

/**
 * Register one in-flight direct turn.
 * @param turn - the turn handle (its entry is created when absent)
 * @returns the turn handle and its unregister function (identity-checked)
 */
export function registerLiveHarnessTurn(
  turn: Omit<LiveHarnessTurn, "entry" | "resolvedProfile"> & {
    entry?: InFlightEntry;
    resolvedProfile?: string;
  },
): { turn: LiveHarnessTurn; unregister: () => void } {
  const handle: LiveHarnessTurn = {
    ...turn,
    entry: turn.entry ?? createInFlightEntry(),
    resolvedProfile: turn.resolvedProfile,
  };

  liveTurns.set(handle.turnId, handle,);
  return {
    turn: handle,
    unregister: () => {
      if (liveTurns.get(handle.turnId,) === handle) { liveTurns.delete(handle.turnId,); }
    },
  };
}

/**
 * Note the selector-resolved profile for a live turn, so a cancel with no
 * factory child can reach the shared connection the turn actually runs on.
 * @param turnId - the live turn
 * @param profile - the candidate profile the selector is attempting
 */
export function noteLiveTurnProfile(turnId: string, profile: string,): void {
  const turn = liveTurns.get(turnId,);
  if (turn) { turn.resolvedProfile = profile; }
}

/**
 * Whether a cancel has fired for a live turn (the pre-adapter window: no
 * child session exists yet, so the abort flag is the only signal).
 * @param turnId - the live turn
 * @returns true when the abort signal of the turn entry has fired
 */
export function liveTurnAborted(turnId: string,): boolean {
  return liveTurns.get(turnId,)?.entry.abortController.signal.aborted ?? false;
}

/**
 * Bounded cancel metadata stored for a live turn by its accepted cancel.
 * @param turnId - the live turn
 * @returns the metadata when the turn is live and the cancel carried fields
 */
export function liveTurnCancelMeta(turnId: string,): HarnessTurnCancelMeta | undefined {
  const meta = liveTurns.get(turnId,)?.cancelMeta;
  return meta === undefined ? undefined : { ...meta, };
}

/**
 * Wrap a factory so every adapter it opens for this turn registers as a
 * cancellable child on the turn's entry — the same seam the queue installs
 * (`queue.ts` factory wrap), reached through `interruptEntry`.
 * @param turn - the live turn whose entry receives the child
 * @param base - the runtime factory
 * @returns the wrapping factory
 */
export function wrapFactoryForLiveTurn(
  turn: LiveHarnessTurn,
  base: HarnessAdapterFactory,
): HarnessAdapterFactory {
  return async (profile, command, factoryOptions,) => {
    const adapter = await base(profile, command, factoryOptions,);
    // A late factory resolution after the turn settled must not resurrect a
    // child on a dead entry: the identity check keeps the map authoritative.
    if (liveTurns.get(turn.turnId,) === turn) {
      registerChild(turn.entry, {
        id: `harness:${profile}`,
        kind: "harness-session",
        cancel: () => adapter.cancel(),
      },);
    }

    return adapter;
  };
}

/**
 * Whether a finished run row exists for this turn id (scoped to the chat
 * when the caller names one): the `already-finished` witness when no live
 * entry remains. A read failure reads as no row, never as a phantom finish.
 * @param database - database
 * @param turnId - the turn id
 * @param chatId - the caller's chat scope, when named
 * @returns true when a harness_runs row carries the turn id
 */
async function hasFinishedRun(
  database: Kysely<DB>,
  turnId: string,
  chatId: string | undefined,
): Promise<boolean> {
  try {
    let query = database
      .selectFrom("harness_runs",)
      .select(["id",],)
      .where("turn_id", "=", turnId,);

    if (chatId !== undefined && chatId !== "") {
      query = query.where("chat_id", "=", chatId,);
    }

    return (await query.executeTakeFirst()) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Cancel one in-flight direct harness turn by turn id.
 *
 * Gated like admission, re-run at cancel time: the caller's LIVE role is
 * resolved in a transaction; an admin may cancel any turn, anyone else must
 * be the turn's owner AND still resolve the same per-thread binding
 * (user/chat/actor principal cascade) the turn was admitted under. The
 * signal then reuses the shared in-flight plumbing: child sessions are
 * interrupted through `interruptEntry`, or the resolved profile's shared
 * connection is cancelled — the adapter's `session/cancel` answer makes the
 * prompt resolve `cancelled`, and the dispatch tail records every row.
 * @param input - database, turn id, optional chat scope, caller user id
 * @returns the cancel outcome (cancelled / already-finished / not-found / …)
 */
export async function cancelLiveHarnessTurn(input: {
  database: Kysely<DB>;
  turnId: string;
  chatId?: string;
  userId: string;
  reason?: string;
  source?: string;
  detail?: string;
},): Promise<HarnessTurnCancelOutcome> {
  const { database, turnId, userId, } = input;
  const turn = liveTurns.get(turnId,);
  if (!turn) {
    return (await hasFinishedRun(database, turnId, input.chatId,))
      ? { ok: true, state: "already-finished", }
      : { ok: false, state: "not-found", reason: `harness turn "${turnId}" is unknown`, };
  }

  if (input.chatId !== undefined && input.chatId !== "" && input.chatId !== turn.chatId) {
    return { ok: false, state: "not-found", reason: `harness turn "${turnId}" is unknown`, };
  }

  // The admission cascade, re-run now: live role, ownership, and (for a
  // non-admin owner) the thread binding — a participant removed from the
  // chat or a demoted caller loses the cancel with the turn's own gate.
  const gateRefusal = await database.transaction().execute(async (trx,) => {
    const liveRole = await resolveUserRole(trx, userId,);
    if (isAdminRole(liveRole,)) { return undefined; }
    if (turn.userId !== userId) {
      return `the caller does not own harness turn "${turnId}"`;
    }

    const binding = await resolveThreadBinding({
      database: trx,
      userId: turn.userId,
      chatId: turn.chatId,
      actorId: turn.actorId,
    },);

    return binding.ok ? undefined : binding.message;
  },);

  if (gateRefusal !== undefined) {
    return { ok: false, state: "forbidden", reason: gateRefusal, };
  }

  const reason = boundCancelText(input.reason,) ?? DEFAULT_CANCEL_REASON;
  turn.cancelMeta = cancelMetaFromInput(input,);

  // Signal: factory children first (the exact sessions behind this turn);
  // the shared connection only once the selector named its profile — before
  // that there is no adapter to reach, and the abort flag alone stops the
  // turn at its candidate gate.
  if (turn.entry.children.size > 0) {
    const failures: string[] = [];
    await interruptEntry(turn.entry, reason, (child, error,) => {
      failures.push(`${child.id}: ${asError(error,).message}`,);
    },);

    if (failures.length > 0) {
      return {
        ok: false,
        state: "not-cancellable",
        reason: `the harness refused cancel: ${failures.join("; ",)}`,
      };
    }
  } else {
    turn.entry.abortController.abort(reason,);
    if (turn.resolvedProfile !== undefined) {
      try {
        await turn.cancelShared();
      } catch (error) {
        return {
          ok: false,
          state: "not-cancellable",
          reason: `the harness refused cancel: ${asError(error,).message}`,
        };
      }
    }
  }

  return { ok: true, state: "cancelled", };
}
