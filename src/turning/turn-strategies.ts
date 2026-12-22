// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Turn Strategies — Pure Selection Functions
 *
 * Each strategy is a pure function: given participants + state, return the
 * selected actor ID. No side effects, no DB access — fully testable.
 *
 * Strategies support both story mode (full orchestration) and group chat mode
 * (lightweight turn selection). The context parameter carries mode-specific
 * data without coupling strategies to either use case.
 */
import type { GroupTurnContext, TurnParticipant, TurnStrategyFn, } from "./types";

// ─── Strategy Registry ─────────────────────────────────────────

import { TurnStrategy, } from "../db/enums";
import type { TurnStrategy as TurnStrategyType, } from "../db/enums";
import { getChildLogger, } from "../logger";
import { TURN_SELECTION_STOP, } from "./classifier-selection";

/**
 * Weighted random selection using talkativity scores.
 *
 * When a `skipActorId` is provided AND at least one other candidate exists,
 * the function filters out the skipped actor before weighting — this is
 * the consecutive-turn guard (BUG-group-cascade-consecutive-turn-guard).
 * @param participants
 * @param skipActorId
 */
function weightedRandomSelect(
  participants: { actorId: string; talkativity: number }[],
  skipActorId?: string | null,
): string {
  const filtered = skipActorId && participants.length > 1
    ? participants.filter((p,) => p.actorId !== skipActorId)
    : participants;

  if (filtered.length === 0) { return participants[0]!.actorId; }

  let totalWeight = 0;
  for (const p of filtered) { totalWeight += p.talkativity; }
  if (totalWeight <= 0) { return filtered[0]!.actorId; }

  let roll = Math.random() * totalWeight;
  for (const p of filtered) {
    roll -= p.talkativity;
    if (roll <= 0) { return p.actorId; }
  }

  return filtered[filtered.length - 1]!.actorId;
}

/**
 * Round-robin: deterministic cycle through the caller-owned turn order.
 *
 * The consecutive-turn guard (BUG-group-cascade-consecutive-turn-guard)
 * advances past the scheduled actor when it is the previous speaker AND
 * alternatives exist. Falls back to the participants array when turnOrder
 * is empty or stale (names no current participant).
 * @param participants
 * @param currentActorId
 * @param _currentTurn
 * @param turnOrder
 * @param _context
 * @param lastActorId
 * @returns the next actorId in the cycle, skipping the previous speaker while alternatives remain
 */
export const roundRobinSelect: TurnStrategyFn = (
  participants,
  currentActorId,
  _currentTurn,
  turnOrder,
  _context,
  lastActorId,
) => {
  const order = turnOrder.length > 0 ? turnOrder : participants.map((p,) => p.actorId);
  const lastIndex = currentActorId ? order.indexOf(currentActorId,) : -1;
  for (let step = 1; step <= order.length; step++) {
    const candidateId = order[(lastIndex + step) % order.length]!;
    if (!participants.some((p,) => p.actorId === candidateId)) { continue; }
    if (candidateId !== lastActorId || participants.length < 2) { return candidateId; }
  }

  // Stale order (nothing matched) or every candidate is the last speaker:
  // first non-last participant, else the first participant.
  return participants.find((p,) => p.actorId !== lastActorId)?.actorId ?? participants[0]!.actorId;
};

export const sceneBasedSelect: TurnStrategyFn = (
  participants,
  currentActorId,
  currentTurn,
  turnOrder,
  context,
  lastActorId,
) => {
  if (currentTurn % 3 === 0) {
    // Skip the narrator override when the narrator is the last speaker
    // AND alternatives exist (BUG-group-cascade-consecutive-turn-guard).
    const narrator = participants.find((p,) => p.agentType === "narrator");
    if (narrator && narrator.actorId !== lastActorId) { return narrator.actorId; }
  }

  return roundRobinSelect(participants, currentActorId, currentTurn, turnOrder, context, lastActorId,);
};

export const initiativeSelect: TurnStrategyFn = (
  participants,
  _currentActorId,
  _currentTurn,
  _turnOrder,
  _context,
  lastActorId,
) => {
  // Consecutive-turn guard: skip the last speaker when alternatives exist
  // (BUG-group-cascade-consecutive-turn-guard).
  const hasInitiative = participants.some((p,) => (p as { initiativeScore?: number }).initiativeScore);
  if (hasInitiative) {
    const boosted = Array.from(participants, (p,) => ({
      actorId: p.actorId,
      talkativity: p.talkativity + ((p as { initiativeScore?: number }).initiativeScore ?? 0) * 3,
    }),);

    return weightedRandomSelect(boosted, lastActorId,);
  }

  return weightedRandomSelect(participants, lastActorId,);
};

/**
 * Validate the context's classifier pick against the current candidate set.
 *
 * The pick (FEAT-classifier-backed-actor-and-beat-selection) is honored only
 * when its actorId is among the passed participants (cooldown/mute filtering
 * already happened upstream, so this also keeps the pick inside the eligible
 * set) and — consecutive-turn guard — when it is not the previous speaker
 * while alternatives exist. Anything else falls back to the deterministic
 * strategy behavior.
 * @param participants
 * @param context
 * @param lastActorId
 */
function classifierPickActorId(
  participants: TurnParticipant[],
  context: GroupTurnContext | Record<string, unknown> | undefined,
  lastActorId: string | null | undefined,
): string | null {
  const pick = (context as GroupTurnContext | undefined)?.classifierPick;
  if (!pick) { return null; }
  if (!participants.some((p,) => p.actorId === pick.actorId)) { return null; }
  if (pick.actorId === lastActorId && participants.length > 1) { return null; }
  return pick.actorId;
}

/**
 * Quest-driven: classifier-proposed actor + beat first, round-robin fallback.
 * @param participants
 * @param currentActorId
 * @param currentTurn
 * @param turnOrder
 * @param context
 * @param lastActorId
 * @returns the classifier's actorId when it is an eligible, non-repeating participant, else the round-robin pick
 */
export const questDrivenSelect: TurnStrategyFn = (
  participants,
  currentActorId,
  currentTurn,
  turnOrder,
  context,
  lastActorId,
) => {
  const classifierActorId = classifierPickActorId(participants, context, lastActorId,);
  if (classifierActorId) { return classifierActorId; }
  // Consecutive-turn guard (BUG-group-cascade-consecutive-turn-guard).
  return roundRobinSelect(participants, currentActorId, currentTurn, turnOrder, context, lastActorId,);
};

/**
 * Hybrid: classifier/scene selection with quest awareness every 5th turn.
 * Group-chat priority: @mention → classifier pick → weighted random.
 * @param participants
 * @param currentActorId
 * @param currentTurn
 * @param turnOrder
 * @param context
 * @param lastActorId
 * @returns the actorId to speak next — mention, classifier pick, or weighted
 *   pick in group mode; quest-driven every 5th turn, scene-based otherwise
 */
export const hybridSelect: TurnStrategyFn = (
  participants,
  currentActorId,
  currentTurn,
  turnOrder,
  context,
  lastActorId,
) => {
  // Group chat mode: use talkativity-weighted selection for liveliness
  const ctx = context as GroupTurnContext | undefined;
  if (ctx?.chatMode === "group") {
    // @mention override: if user mentioned someone, they get priority
    // (only honored when the mentioned actor isn't the previous speaker —
    // BUG-group-cascade-consecutive-turn-guard). Explicit mentions win over
    // the classifier pick (FEAT-classifier-backed-actor-and-beat-selection).
    if (ctx.mentionedActorId && ctx.mentionedActorId !== lastActorId) {
      const mentioned = participants.find((p,) => p.actorId === ctx.mentionedActorId);
      if (mentioned) { return mentioned.actorId; }
    }

    // Classifier-proposed actor (already participant-validated upstream).
    const classifierActorId = classifierPickActorId(participants, context, lastActorId,);
    if (classifierActorId) { return classifierActorId; }
    // Context-mention boost: actors mentioned in recent messages get a weight bump
    const boosted = Array.from(participants, (p,) => ({
      ...p,
      talkativity: p.talkativity + (ctx.recentActorIds?.includes(p.actorId,) ? 3 : 0),
    }),);

    return weightedRandomSelect(boosted, lastActorId,);
  }

  // Story mode: scene-based with quest triggers
  if (currentTurn % 5 === 0) {
    return questDrivenSelect(participants, currentActorId, currentTurn, turnOrder, context, lastActorId,);
  }

  return sceneBasedSelect(participants, currentActorId, currentTurn, turnOrder, context, lastActorId,);
};

/**
 * AI selector: classifier-proposed actor first; STOP asks the caller to end
 * the round, and any missing/invalid pick fails closed to deterministic
 * round-robin so a flaky classifier never stalls the cascade.
 * @param participants
 * @param currentActorId
 * @param currentTurn
 * @param turnOrder
 * @param context
 * @param lastActorId
 * @returns the classifier actorId, STOP to end the round, or the round-robin fallback
 */
export const aiSelectorSelect: TurnStrategyFn = (
  participants,
  currentActorId,
  currentTurn,
  turnOrder,
  context,
  lastActorId,
) => {
  const pick = (context as GroupTurnContext | undefined)?.classifierPick;
  if (pick?.actorId === TURN_SELECTION_STOP) { return TURN_SELECTION_STOP; }
  const classifierActorId = classifierPickActorId(participants, context, lastActorId,);
  if (classifierActorId) { return classifierActorId; }
  const log = getChildLogger("turn-strategies",);
  if (pick) {
    log?.warn("ai_selector refused classifier pick; falling back to round-robin", {
      requestedActorId: pick.actorId,
      lastActorId,
    },);
  } else {
    log?.debug("ai_selector refused missing classifier pick; falling back to round-robin", {
      lastActorId,
    },);
  }

  return roundRobinSelect(participants, currentActorId, currentTurn, turnOrder, context, lastActorId,);
};

export const STRATEGY_MAP: Record<TurnStrategyType, TurnStrategyFn> = {
  [TurnStrategy.RoundRobin]: roundRobinSelect,
  [TurnStrategy.SceneBased]: sceneBasedSelect,
  [TurnStrategy.Initiative]: initiativeSelect,
  [TurnStrategy.QuestDriven]: questDrivenSelect,
  [TurnStrategy.Hybrid]: hybridSelect,
  [TurnStrategy.AiSelector]: aiSelectorSelect,
};
