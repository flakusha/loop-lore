// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Card Battle Routes — POST /api/v1/card-battle/start, POST /api/v1/card-battle/play, GET /api/v1/card-battle/actions
 */

import { HttpStatus, jsonError, jsonResponse, } from "../../../../src/routes/http-utils";
import { readJsonBody, } from "../../validation";
import { cardToString, initBattle, playBattleCard, } from "./engine";
import { parsePlayBody, parseStartBody, } from "./schema";
import { COMBAT_ACTIONS, } from "./types";
import type { Card, CardBattleState, CombatCardAction, } from "./types";

/** Display metadata per combat action — keyed by the shared action list. */
const ACTION_DETAILS: Record<CombatCardAction, { name: string; description: string }> = {
  attack: { name: "Attack", description: "Full offensive — damage ×1.5, no bonus to compare", },
  defend: { name: "Defend", description: "Block stance — +3 to comparison, damage ×0.5", },
  feint: { name: "Feint", description: "Deceptive — -2 to comparison, damage ×2.0", },
  bluff: { name: "Bluff", description: "Standard play — no modifiers", },
  charm: { name: "Charm", description: "Seductive — +1 to comparison, damage ×0.8", },
};

/**
 * Handle POST /api/v1/card-battle/start
 *
 * Body: { playerHp?: number, difficulty?: string, handSize?: number }
 *
 * Creates a new card battle.
 */
export async function handleStart(request: Request,): Promise<Response | null> {
  const url = new URL(request.url,);
  if (url.pathname !== "/api/v1/card-battle/start" || request.method !== "POST") return null;

  const body = await readJsonBody(request,);
  if (!body.ok) {
    return jsonError(body.error, HttpStatus.BadRequest,);
  }

  const input = parseStartBody(body.value,);
  if (!input.ok) {
    return jsonError(input.error, HttpStatus.BadRequest,);
  }

  const state = initBattle(input.value.playerHp, input.value.difficulty, input.value.handSize,);

  // The full state travels with the client: /play is stateless and replays it.
  return jsonResponse({
    state,
    playerHand: state.playerHand,
    handDisplay: state.playerHand.map((c, i,) => ({ index: i, card: cardToString(c,), value: c.value, })),
  },);
}

/**
 * Handle POST /api/v1/card-battle/play
 *
 * Body: { cardIndex: number, action: string, state: CardBattleState }
 *
 * Plays a card in an ongoing battle. Full state sent client-side for stateless API.
 */
export async function handlePlay(request: Request,): Promise<Response | null> {
  const url = new URL(request.url,);
  if (url.pathname !== "/api/v1/card-battle/play" || request.method !== "POST") return null;

  const body = await readJsonBody(request,);
  if (!body.ok) {
    return jsonError(body.error, HttpStatus.BadRequest,);
  }

  const input = parsePlayBody(body.value,);
  if (!input.ok) {
    return jsonError(input.error, HttpStatus.BadRequest,);
  }

  // Client sends full state for stateless play
  const battleState = input.value.state as unknown as CardBattleState;

  try {
    const round = playBattleCard(battleState, input.value.cardIndex, input.value.action,);

    const newCard = battleState.playerHand.length > 0
      ? battleState.playerHand[battleState.playerHand.length - 1]
      : undefined;

    return jsonResponse({
      round,
      state: battleState,
      playerHand: battleState.playerHand,
      handDisplay: battleState.playerHand.map((c: Card, i: number,) => ({
        index: i,
        card: cardToString(c,),
        value: c.value,
      })),
      newCard: newCard ? { card: cardToString(newCard,), value: newCard.value, } : undefined,
      finished: battleState.finished,
      winner: battleState.winner,
    },);
  } catch (error) {
    return jsonError((error as Error).message, HttpStatus.BadRequest,);
  }
}

/**
 * Handle GET /api/v1/card-battle/actions
 *
 * Returns available combat actions and their descriptions.
 */
export async function handleActions(request: Request,): Promise<Response | null> {
  const url = new URL(request.url,);
  if (url.pathname !== "/api/v1/card-battle/actions" || request.method !== "GET") return null;

  return jsonResponse({
    actions: COMBAT_ACTIONS.map((id,) => ({ id, ...ACTION_DETAILS[id], })),
    cardValues: "2=2, 3=3, ..., 10=10, J=11, Q=12, K=13, A=14",
    suitBreak: "Tie-break: spades > hearts > diamonds > clubs",
  },);
}
