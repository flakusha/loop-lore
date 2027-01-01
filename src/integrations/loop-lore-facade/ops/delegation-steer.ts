// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/delegation-steer.ts — the steer/stop
// half of the `delegate_task` facade op (two-command model, Option C), plus
// the shared helpers spawn/steer both use. Moved out of delegation.ts so the
// spawn/list/envelope core and the steer/cancel handlers each stay under the
// size budget; delegation.ts re-exports nothing new — registerDelegateTaskOps
// still owns dispatch and imports these handlers/schemas from here.

import { type Static, } from "@sinclair/typebox";
import { t, } from "elysia";
import { randomUUID, } from "node:crypto";
import { recordExecRun, } from "../../../harness/exec-recorder";
import { checkPromptInjection, } from "../../../validation/prompt-injection";
import {
  cancelQueuedTurn,
  cancelRunningTurn,
  getQueuedTurn,
  insertQueuedTurns,
  listQueuedTurns,
  MAX_QUEUE_LIMIT,
  type QueuedTurnRow,
} from "../../harness/queue-store";
import type { FacadeResult, } from "../types";
import type { DelegationCaps, DelegationFacadeDeps, } from "./delegation";
import { notFoundResult, } from "./shared";

/** `turn_key` prefix marking a queue row as a delegated child. */
export const DELEGATE_TURN_KEY_PREFIX = "delegate:";

/** Batch namespace for spawned children (one batch per child). */
export const DELEGATE_BATCH_PREFIX = "dlgt:";

/**
 * Whether a queue row is a delegation child (vs a queue-pump turn).
 * Four call sites share this prefix check in lockstep.
 */
export function isDelegationRow(turnKey: string | null,): boolean {
  return turnKey !== null && turnKey.startsWith(DELEGATE_TURN_KEY_PREFIX,);
}

/** Whether a queue status still counts as outstanding for list/the cap. */
export function isOutstanding(status: string,): boolean {
  return status === "queued" || status === "running";
}

/** `cancel` (queued kill-switch) and `stop` (explicit hard stop) share one handler. */
export const DelegateCancelBody = t.Object({
  action: t.Union([t.Literal("cancel",), t.Literal("stop",),],),
  delegationId: t.String({ minLength: 1, },),
},);

export const DelegateSteerBody = t.Object({
  action: t.Literal("steer",),
  delegationId: t.String({ minLength: 1, },),
  instruction: t.Optional(t.String({ minLength: 1, },),),
  prompt: t.Optional(t.String({ minLength: 1, },),),
},);

/** Prompt-injection gate shared by spawn/steer; false when moderation hooks are off. */
export async function injectionBlocked(
  deps: DelegationFacadeDeps,
  userId: string,
  chatId: string,
  text: string,
): Promise<boolean> {
  if (deps.config.hooks?.enableModerationHooks === false) { return false; }
  const injection = await checkPromptInjection(text, {
    config: deps.config,
    db: deps.database,
    userId,
    chatId,
  },);

  return injection.verdict === "blocked";
}

/** Outstanding delegation children (queued + running) for one principal. */
export async function outstandingChildren(
  deps: DelegationFacadeDeps,
  userId: string,
  caps: DelegationCaps,
): Promise<QueuedTurnRow[]> {
  const rows = await listQueuedTurns(deps.database, { limit: caps.maxListLimit, },);
  return rows.filter((row,) =>
    row.requested_by === userId && isDelegationRow(row.turn_key,) && isOutstanding(row.status,)
  );
}

/** The owned delegation row, or null — handlers collapse null to 404. */
async function findOwnedChild(
  deps: DelegationFacadeDeps,
  userId: string,
  delegationId: string,
): Promise<QueuedTurnRow | null> {
  const row = await getQueuedTurn(deps.database, delegationId,);
  return row && row.requested_by === userId && isDelegationRow(row.turn_key,) ? row : null;
}

/**
 * Drop queued steer follow-ups chained from a just-stopped child: a steer
 * racing a hard stop must be dropped, not replayed (DECISION race rule).
 * Scan shares the list ceiling convention.
 */
async function dropSteerFollowUps(
  deps: DelegationFacadeDeps,
  userId: string,
  parentId: string,
): Promise<void> {
  const suffix = `:from:${parentId}`;
  const rows = await listQueuedTurns(deps.database, { limit: MAX_QUEUE_LIMIT, },);
  for (const row of rows) {
    if (
      row.requested_by === userId && row.status === "queued" &&
      (row.turn_key ?? "").endsWith(suffix,)
    ) {
      await cancelQueuedTurn(deps.database, row.id, new Date().toISOString(),);
    }
  }
}

/**
 * Handle `cancel`/`stop` (two-command model, Option C): queued cancelled via
 * `cancelQueuedTurn`; running hard-stopped via `cancelRunningTurn`
 * (status-only, reason in `error_message` — the error-code vocabulary is
 * closed). The row verdict is authoritative: the in-flight dispatch terminal
 * write is conditional on `running`, so it cannot resurrect the child;
 * partial output survives only in the exec-log audit trail.
 * @param opts - the calling principal, the parsed body and deps
 * @returns the cancellation outcome
 */
export async function handleCancel(opts: {
  userId: string;
  body: Static<typeof DelegateCancelBody>;
  deps: DelegationFacadeDeps;
},): Promise<FacadeResult> {
  const { userId, body, deps, } = opts;
  // 404 when another principal owns the child (or a non-delegation row):
  // existence must not leak across principals — the shared facade rule.
  const row = await findOwnedChild(deps, userId, body.delegationId,);
  if (!row) { return notFoundResult("delegation not found",); }

  const now = new Date().toISOString();
  let moved: number;
  let hardStop = false;
  if (row.status === "queued") {
    moved = await cancelQueuedTurn(deps.database, row.id, now,);
  } else if (row.status === "running") {
    hardStop = true;
    moved = await cancelRunningTurn(deps.database, {
      id: row.id,
      now,
      reason: `hard stop by caller via delegate_task ${body.action}`,
    },);
  } else {
    return {
      ok: false,
      status: 409,
      json: { error: "already_finished", message: `turn already ${row.status}`, },
    };
  }

  if (moved === 0) {
    return {
      ok: false,
      status: 409,
      json: { error: "already_finished", message: "turn left the outstanding state before cancel landed", },
    };
  }

  await dropSteerFollowUps(deps, userId, row.id,);
  recordExecRun({
    taskType: "harness",
    model: "delegation",
    runMs: 0,
    result: "cancelled",
    task: `delegate_task ${body.action}`,
    profile: row.profile,
    msg: `child ${row.turn_key ?? row.id} by ${userId}${hardStop ? " (hard stop, was running)" : ""}`,
  },);

  return {
    ok: true,
    status: 200,
    json: { delegationId: row.id, status: "cancelled", hardStop, },
  };
}

/**
 * Handle `steer`: queue a follow-up instruction for the child, consumed at
 * the next turn boundary — never mid-turn. The follow-up is ONE new queue
 * row (same profile/chat/actor/principal, chained via `:from:<childId>`)
 * that the existing pump runs after the child finishes, inheriting the
 * per-profile serialization. A terminal child drops the steer (409); a
 * hard stop cascade-cancels queued follow-ups (see `dropSteerFollowUps`).
 * @param opts - the calling principal, the parsed body, deps and caps
 * @returns the follow-up delegation record
 */
export async function handleSteer(opts: {
  userId: string;
  userRole: string | null;
  body: Static<typeof DelegateSteerBody>;
  deps: DelegationFacadeDeps;
  caps: DelegationCaps;
},): Promise<FacadeResult> {
  const { userId, userRole, body, deps, caps, } = opts;
  const instruction = (body.instruction ?? body.prompt ?? "").trim();
  if (!instruction) {
    return {
      ok: false,
      status: 400,
      json: { error: "steer_instruction_required", message: "steer requires a non-empty instruction", },
    };
  }

  const row = await findOwnedChild(deps, userId, body.delegationId,);
  if (!row) { return notFoundResult("delegation not found",); }
  if (!isOutstanding(row.status,)) {
    return {
      ok: false,
      status: 409,
      json: { error: "already_finished", message: `turn already ${row.status}; steer dropped`, },
    };
  }

  if (await injectionBlocked(deps, userId, row.chat_id, instruction,)) {
    return {
      ok: false,
      status: 403,
      json: { error: "injection_detected", message: "Steer instruction rejected: prompt injection detected.", },
    };
  }

  if ((await outstandingChildren(deps, userId, caps,)).length >= caps.maxActiveChildren) {
    return {
      ok: false,
      status: 429,
      json: { error: "too_many_children", message: "active delegation cap reached", },
    };
  }

  const id = randomUUID();
  await insertQueuedTurns(deps.database, [{
    id,
    batchId: `${DELEGATE_BATCH_PREFIX}${id}`,
    profile: row.profile,
    prompt:
      `Steer follow-up for delegation ${row.id} — apply at this turn boundary at the latest, without restarting work already done: ${instruction}`,
    chatId: row.chat_id,
    actorId: row.actor_id,
    requestedBy: userId,
    requestedRole: row.requested_role ?? userRole,
    turnKey: `${DELEGATE_TURN_KEY_PREFIX}${id}:from:${row.id}`,
    worktreeRef: row.worktree_ref ?? undefined,
    createdAt: new Date().toISOString(),
  },],);

  recordExecRun({
    taskType: "harness",
    model: "delegation",
    runMs: 0,
    result: "ok",
    task: "delegate_task steer",
    profile: row.profile,
    msg: `steer for child ${row.turn_key ?? row.id} by ${userId} -> follow-up ${id}`,
  },);

  return {
    ok: true,
    status: 201,
    json: {
      delegationId: row.id,
      followUpDelegationId: id,
      status: "queued",
      consumedAt: "next_turn_boundary",
    },
  };
}
