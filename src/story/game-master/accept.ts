// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Game Master Service — Response Acceptance Dispatcher
 *
 * acceptResponse: evaluate, extract/apply events, decide escalation
 * or regeneration. humanOverride: apply a caller-provided decision.
 */
import { GameMasterType, } from "../../db/enums";
import { TurnStatus, turnStatusMachine, } from "../../db/enums-story/turns";
import { TransitionError, } from "../../db/state";
import { getChildLogger, } from "../../logger";
import { safeJsonStringify, } from "../../utils";
import { applyEvents, extractEvents, validateEvents, } from "../events";
import type { GameMasterDecision, WorldEvent, } from "../types";
import { buildResult, } from "./decisions";
import type { GmState, GmTurnResult, } from "./types";

/**
 * Persist a non-accepted turn outcome so the row does not stay `pending`.
 *
 * CAS on the status read at accept time: a turn concurrently moved to a
 * terminal status is never overwritten, and an illegal transition (per
 * `turnStatusMachine`) is a no-op rather than a throw — the branch's
 * result shape is unchanged for callers.
 * @param state
 * @param turnId
 * @param fromStatus Status read when the turn was loaded.
 * @param status Terminal outcome to persist.
 * @param response Response received, when the branch has one.
 * @returns {Promise<void>}
 */
async function persistTurnOutcome(
  state: GmState,
  turnId: string,
  fromStatus: TurnStatus,
  status: TurnStatus,
  response?: string,
): Promise<void> {
  const log = getChildLogger("gm-accept",);
  if (!turnStatusMachine.canTransition(fromStatus, status,)) {
    log?.warn("persistTurnOutcome: illegal transition — outcome not persisted", {
      turnId,
      fromStatus,
      status,
      reason: "illegal_transition",
    },);

    return;
  }

  const now = new Date().toISOString();
  const updated = await state.db
    .updateTable("story_turns",)
    .set({
      status,
      completed_at: now,
      updated_at: now,
      ...(response !== undefined ? { response_received: response, } : {}),
    },)
    .where("id", "=", turnId,)
    .where("status", "=", fromStatus,)
    .executeTakeFirst();

  // The CAS matched zero rows: the turn moved on between the read and the
  // write. The outcome is silently dropped, so record it.
  if (Number(updated?.numUpdatedRows ?? 0,) === 0) {
    log?.warn("persistTurnOutcome: CAS matched no row — outcome not persisted", {
      turnId,
      fromStatus,
      status,
      reason: "no_rows_updated",
    },);
  }
}

/**
 * Accept a response and process it through the full pipeline
 * @param state
 * @param turnId
 * @param response
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<GmTurnResult>}
 */
export async function acceptResponse(state: GmState, turnId: string, response: string,): Promise<GmTurnResult> {
  const turn = await state.db
    .selectFrom("story_turns",)
    .selectAll()
    .where("id", "=", turnId,)
    .executeTakeFirst();

  if (!turn) { throw new Error(`Turn ${turnId} not found`,); }

  const actor = await state.db
    .selectFrom("actors",)
    .select("display_name",)
    .where("id", "=", turn.actor_id,)
    .executeTakeFirst();

  const context = await state.worldState.buildContext(turn.chat_id,);

  const qualityEval = state.evaluator.evaluate({
    response,
    prompt: turn.prompt_sent,
    actorName: actor?.display_name ?? "unknown",
    context: context ?? undefined,
  },);

  const worldEvents = extractEvents({
    messageContent: response,
    actorId: turn.actor_id,
    currentLocationId: context?.world.currentLocation.id ?? null,
  },);

  let validatedEvents: WorldEvent[] = [];
  if (context) {
    const validated = await validateEvents({ db: state.db, worldId: context.world.id, events: worldEvents, },);
    if (validated.valid) {
      validatedEvents = validated.filteredEvents;
    }
  }

  let regenerationSuggested = false;
  let escalated = false;

  if (qualityEval.escalationReason) {
    escalated = true;
    if (state.config.type === GameMasterType.Hybrid || state.config.type === GameMasterType.Human) {
      // Persist the escalation: returning without writing left the row
      // `pending` forever (escalated is terminal in the turn machine).
      await persistTurnOutcome(state, turnId, turn.status, TurnStatus.Escalated, response,);
      return buildResult({
        turn,
        response,
        qualityEval,
        worldEvents,
        accepted: true,
        escalated: true,
        regenerationSuggested: false,
      },);
    }
  }

  if (qualityEval.regenerationReason) {
    const canRegen = await state.turnManager.requestRegeneration(turnId, qualityEval.regenerationReason,);
    regenerationSuggested = true;
    if (canRegen) {
      // `requestRegeneration` only records the retry in chat story_state;
      // persist this attempt as `failed` (failed → regenerating stays
      // legal) so it does not linger as `pending`.
      await persistTurnOutcome(state, turnId, turn.status, TurnStatus.Failed, response,);
      return buildResult({
        turn,
        response,
        qualityEval,
        worldEvents,
        accepted: false,
        escalated: false,
        regenerationSuggested: true,
      },);
    }

    escalated = true;
  }

  const accepted = !regenerationSuggested && !escalated;
  if (accepted) {
    if (!turnStatusMachine.canTransition(turn.status, TurnStatus.Accepted,)) {
      throw new TransitionError(turn.status, TurnStatus.Accepted,);
    }

    await state.db.transaction().execute(async (trx,) => {
      if (context && validatedEvents.length > 0) {
        await applyEvents({
          db: state.db,
          trx,
          worldId: context.world.id,
          events: validatedEvents,
          chatId: turn.chat_id,
        },);
      }

      await trx
        .updateTable("story_turns",)
        .set({
          response_received: response,
          quality_score: qualityEval.scores.overall,
          quality_details: (() => {
            const r = safeJsonStringify(qualityEval.details,);
            return r.ok ? r.value : "{}";
          })(),
          status: TurnStatus.Accepted,
          completed_at: new Date().toISOString(),
          world_events: (() => {
            const r = safeJsonStringify(worldEvents,);
            return r.ok ? r.value : "[]";
          })(),
        },)
        .where("id", "=", turnId,)
        .execute();
    },);

    await state.turnManager.recordTurn();
  }

  if (!accepted && escalated) {
    // LLM escalation and regeneration-cap-exceeded fall-through land here:
    // persist `escalated` (terminal) instead of leaving the row `pending`.
    await persistTurnOutcome(state, turnId, turn.status, TurnStatus.Escalated, response,);
  }

  return buildResult({
    turn,
    response,
    qualityEval,
    worldEvents,
    accepted,
    escalated,
    regenerationSuggested,
  },);
}

/**
 * Human GM provides an override decision
 * @param state
 * @param _chatId
 * @param turnId
 * @param decision
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function humanOverride(
  state: GmState,
  _chatId: string,
  turnId: string,
  decision: GameMasterDecision,
): Promise<void> {
  const gmSerialized = safeJsonStringify(decision,);
  if (!gmSerialized.ok) {
    throw new Error(`humanOverride: failed to serialize decision: ${gmSerialized.error}`,);
  }

  const turn = await state.db
    .selectFrom("story_turns",)
    .select("status",)
    .where("id", "=", turnId,)
    .executeTakeFirst();

  if (!turn) { throw new Error(`Turn ${turnId} not found`,); }
  if (!turnStatusMachine.canTransition(turn.status, TurnStatus.Accepted,)) {
    throw new TransitionError(turn.status, TurnStatus.Accepted,);
  }

  await state.db
    .updateTable("story_turns",)
    .set({
      gm_decision: gmSerialized.value,
      status: TurnStatus.Accepted,
      completed_at: new Date().toISOString(),
    },)
    .where("id", "=", turnId,)
    .execute();
}
