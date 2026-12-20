// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle command-action dispatch.
 *
 * The `battle-*` command actions render/update/clear the VN-style battle
 * panel from response payloads. Kept apart from `dispatch.ts` (the general
 * chat-action router) so each file stays under 250L.
 */

import type {
  BattleCombatantView,
  BattleItemView,
  BattleLogEntryView,
  BattleRollView,
  BattleSummaryView,
  BattleView,
  EnvironmentalEffect,
} from "../../battle/panel";

import { showBattleResultOverlay, } from "../../vn/battle-result-overlay";
import type { ActionHandler, } from "./dispatch";

export type { ActionHandler, };

/**
 * Render the battle panel from a `battle-*` command action payload.
 * @param ctx
 * @param payload
 */
function renderBattleFromPayload(
  ctx: unknown,
  payload: Record<string, unknown> | null,
): void {
  const raw = payload?.battle;
  if (!isBattleViewShape(raw,)) { return; }
  const combatants: BattleCombatantView[] = [];
  for (const c of raw.combatants) {
    if (!isCombatantShape(c,)) { continue; }
    combatants.push({
      id: c.id,
      name: c.name,
      hp: c.hp,
      maxHp: c.maxHp,
      initiative: c.initiative,
      conditions: Array.isArray(c.conditions,) ? c.conditions.filter(isConditionShape,) : [],
      actions: typeof c.actions === "number" ? c.actions : undefined,
      bonusActions: typeof c.bonusActions === "number" ? c.bonusActions : undefined,
      reactions: typeof c.reactions === "number" ? c.reactions : undefined,
      ac: typeof c.ac === "number" ? c.ac : undefined,
      attackBonus: typeof c.attackBonus === "number" ? c.attackBonus : undefined,
    },);
  }

  const log: BattleLogEntryView[] = Array.isArray(raw.log,)
    ? raw.log.filter(isLogEntryShape,)
    : [];

  const environmentalEffects: EnvironmentalEffect[] = Array.isArray(raw.environmentalEffects,)
    ? raw.environmentalEffects.filter(isEffectShape,)
    : [];

  const rawSummary = payload?.summary;
  const summary = isSummaryShape(rawSummary,) ? rawSummary : undefined;
  const view: BattleView = {
    id: raw.id,
    status: raw.status,
    round: raw.round,
    turnIndex: raw.turnIndex,
    combatants,
    items: Array.isArray(raw.items,) ? raw.items.filter(isItemShape,) : [],
    log,
    environmentalEffects,
    ...(summary ? { summary, } : {}),
  };

  const panel = ctx as { renderBattlePanel(view: BattleView,): void } | null;
  panel?.renderBattlePanel(view,);
  // Terminal summary in VN mode: result overlay over the stage (no-op in chat).
  if (summary) { showBattleResultOverlay(summary,); }
}

/**
 * @param value
 * @returns true when `value` has the shape of a battle view payload.
 */
function isBattleViewShape(value: unknown,): value is {
  id: string;
  status: "active" | "completed" | "abandoned";
  round: number;
  turnIndex: number;
  combatants: unknown[];
  items?: unknown;
  log?: unknown;
  environmentalEffects?: unknown;
} {
  if (!value || typeof value !== "object") { return false; }
  const v = value as Record<string, unknown>;
  const validStatus = ["active", "completed", "abandoned",].includes(String(v.status,),);
  return (
    typeof v.id === "string" &&
    validStatus &&
    typeof v.round === "number" &&
    typeof v.turnIndex === "number" &&
    Array.isArray(v.combatants,)
  );
}

/**
 * @param value
 * @returns true when `value` has a combatant view shape.
 */
function isCombatantShape(value: unknown,): value is BattleCombatantView {
  if (!value || typeof value !== "object") { return false; }
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    typeof v.hp === "number" &&
    typeof v.maxHp === "number" &&
    typeof v.initiative === "number"
  );
}

/**
 * @param value
 * @returns true when `value` has a battle-item view shape.
 */
function isItemShape(value: unknown,): value is BattleItemView {
  if (!value || typeof value !== "object") { return false; }
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    typeof v.quantity === "number"
  );
}

/**
 * @param value
 * @returns true when `value` is a non-empty condition string.
 */
function isConditionShape(value: unknown,): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * @param value
 * @returns true when `value` has an environmental-effect shape.
 */
function isEffectShape(value: unknown,): value is EnvironmentalEffect {
  if (!value || typeof value !== "object") { return false; }
  return typeof (value as Record<string, unknown>).name === "string";
}

/**
 * @param value
 * @returns true when `value` has a battle-log entry shape.
 */
function isLogEntryShape(value: unknown,): value is BattleLogEntryView {
  if (!value || typeof value !== "object") { return false; }
  const v = value as Record<string, unknown>;
  const damageOk = v.damage === undefined || typeof v.damage === "number";
  const rollOk = v.roll === undefined || isRollShape(v.roll,);
  return (
    typeof v.type === "string" &&
    damageOk &&
    rollOk &&
    typeof v.description === "string"
  );
}

/**
 * @param value
 * @returns true when `value` has the shape of a deterministic battle summary.
 */
function isSummaryShape(value: unknown,): value is BattleSummaryView {
  if (!value || typeof value !== "object") { return false; }
  const v = value as Record<string, unknown>;
  const winnerOk = v.winner === null || v.winner === "player" || v.winner === "enemy";
  const proseOk = v.prose === undefined || typeof v.prose === "string";
  const stringList = (x: unknown,): x is string[] => Array.isArray(x,) && x.every((item,) => typeof item === "string");

  return (
    typeof v.battleId === "string" &&
    typeof v.over === "boolean" &&
    winnerOk &&
    typeof v.rounds === "number" &&
    stringList(v.survivors,) &&
    stringList(v.fallen,) &&
    stringList(v.lines,) &&
    proseOk
  );
}

/**
 * @param value
 * @returns true when `value` has the shape of a battle roll summary.
 */
function isRollShape(value: unknown,): value is BattleRollView {
  if (!value || typeof value !== "object") { return false; }
  const v = value as Record<string, unknown>;
  return (
    typeof v.natural === "number" &&
    typeof v.modifier === "number" &&
    typeof v.total === "number" &&
    typeof v.dc === "number" &&
    typeof v.hit === "boolean" &&
    typeof v.criticalMiss === "boolean"
  );
}

export const battleActionHandlers: Record<string, ActionHandler> = {
  "battle-started": (ctx, payload,) => {
    renderBattleFromPayload(ctx, payload,);
  },
  "battle-updated": (ctx, payload,) => {
    renderBattleFromPayload(ctx, payload,);
  },
  "battle-status": (ctx, payload,) => {
    renderBattleFromPayload(ctx, payload,);
  },
  "battle-ended": (ctx, payload,) => {
    if (payload?.battle) {
      renderBattleFromPayload(ctx, payload,);
      return;
    }

    (ctx as { renderBattlePanel(view: unknown,): void }).renderBattlePanel(null,);
  },
};
