// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle Interaction Panel — VN-style turn-based combat surface.
 *
 * Renders the active chat battle (roster + action bar) and lets the user act
 * on it with mouse or keyboard, reusing the VN choice-card interaction model:
 *
 *   Mouse  — click a combatant tile to select it as the target, click an
 *            action (Attack / Heal / End) to execute it.
 *   Keys   — ←/→ cycle focus through combatants + actions, Enter/Space
 *            triggers the focused element, Esc clears the selection.
 *
 * Commands are dispatched by sending slash commands through the chat's
 * existing message path (the `/attack`, `/heal`, `/battle` handlers), so the
 * panel needs no new server API.
 *
 * Split across:
 * - `commands.ts` — pure types + `battleCommandFor` command mapping (tested)
 * - `render.ts`   — DOM builders (header / roster / action bar)
 */

import {
  type BattleActionKind,
  battleCommandFor,
  battleItemCommandFor,
  type BattleItemView,
  type BattleView,
} from "./commands.js";

import { t, } from "../alpine/i18n";
import { fetchAttackRollPreview, } from "./api.js";
import { renderBattleLog, } from "./battle-log.js";
import { renderBattleEndCard, } from "./end-card.js";
import { buildFocusTargets, handlePanelKey, type PanelFocusDeps, rebuildFocus, } from "./panel-focus.js";
import {
  announceBattle,
  type BattleAnnouncer,
  createBattleAnnouncer,
  registerBattleSlotHandlers,
} from "./panel-live.js";
import {
  type BattleRenderCallbacks,
  renderActions,
  renderHeader,
  renderItems,
  renderRoster,
} from "./render.js";
import { renderTargetSelector, type TargetOption, } from "./target-selection.js";
import { renderTurnOrder, } from "./turn-order.js";

export {
  type BattleActionKind,
  type BattleCombatantView,
  battleCommandFor,
  type BattleItemView,
  type BattleLogEntryView,
  type BattleRollView,
  type BattleSummaryView,
  type BattleView,
  type EnvironmentalEffect,
} from "./commands.js";

/** Bridge the battle panel to the host chat component. */
export interface BattlePanelContext {
  /** Send a slash command through the chat's message path. */
  sendCommand: (command: string,) => Promise<void>;
  /** Surface a transient info message (e.g. an HTTP attack-roll preview). */
  notify?: (message: string,) => void;
}

let container: HTMLElement | null = null;
let ctx: BattlePanelContext | null = null;
let keyHandler: ((e: KeyboardEvent,) => void) | null = null;

/** Live-region announcer; null while no panel is mounted. */
let announcer: BattleAnnouncer | null = null;

/** Unregisters the battle-slot keynav handlers (null while unmounted). */
let unregisterSlots: (() => void) | null = null;
/** Panel state + actions, shared with the keyboard-focus module. */
const deps: PanelFocusDeps = {
  selectedTargetId: null,
  itemsOpen: false,
  battle: null,
  focusTargets: [],
  focusedIndex: 0,
  render,
  toggleItems,
  dispatchItem,
  executeAction,
};

/**
 * Mount the battle panel into a container.
 * @param containerEl - DOM element to render into
 * @param battleCtx - Send bridge + option access
 * @returns {void}
 */
export function mountBattlePanel(
  containerEl: HTMLElement,
  battleCtx: BattlePanelContext,
): void {
  container = containerEl;
  ctx = battleCtx;
  container.classList.add("battle-panel",);
  keyHandler = (e: KeyboardEvent,) => handlePanelKey(e, deps,);
  container.addEventListener("keydown", keyHandler,);
  announcer = createBattleAnnouncer();
  unregisterSlots = registerBattleSlotHandlers(deps,);
  render();
}

/**
 * Destroy the battle panel, detaching listeners and clearing state.
 * @returns {void}
 */
export function destroyBattlePanel(): void {
  if (container && keyHandler) {
    container.removeEventListener("keydown", keyHandler,);
  }

  if (unregisterSlots) { unregisterSlots(); }
  unregisterSlots = null;
  announcer = null;
  container = null;
  ctx = null;
  deps.battle = null;
  deps.selectedTargetId = null;
  deps.itemsOpen = false;
  deps.focusTargets = [];
  deps.focusedIndex = 0;
  keyHandler = null;
}

/**
 * Render (or update) the battle from a command response payload.
 * @param view The battle state serialized by a `battle-*` command action
 * @returns {void}
 */
export function renderBattle(view: BattleView,): void {
  deps.battle = view;
  deps.selectedTargetId = null;
  deps.itemsOpen = false;
  if (deps.battle.status === "active") {
    buildFocusTargets(deps,);
  } else {
    deps.focusTargets = [];
  }

  render();
}

/**
 * Re-render from the last battle state (used after a command completes).
 * @returns {void}
 */
export function refreshBattle(): void {
  render();
}

// ── Rendering ──────────────────────────────────────────

/**
 * Roster mapped to single-target picker options: every combatant is an
 * option, defeated ones visibly disabled, the acting combatant named as the
 * self-target. The engine has no multi-target verbs, so no area option exists.
 * @param battle - The battle whose roster supplies the options
 * @returns Picker options in roster order
 */
function targetOptions(battle: BattleView,): TargetOption[] {
  const acting = battle.combatants[battle.turnIndex] ?? null;
  return Array.from(battle.combatants, (c,) => ({
    id: c.id,
    name: c.id === acting?.id ? `${c.name} (acting)` : c.name,
    disabled: c.hp <= 0,
  }),);
}

/** */
function render(): void {
  if (!container) { return; }

  container.replaceChildren();

  // Re-append the persistent live region so announcements survive the wipe;
  // announceBattle only touches the text on real state changes.
  if (announcer) {
    container.append(announcer.node,);
    announceBattle(announcer, deps.battle,);
  }

  if (!deps.battle) {
    const hint = document.createElement("div",);
    hint.className = "battle-panel-empty";
    hint.textContent = "No active battle. Start one with /battle start.";
    container.append(hint,);
    return;
  }

  const overlay = document.createElement("div",);
  overlay.className = "battle-panel-content";
  overlay.tabIndex = 0; // make the panel focusable for keyboard nav
  overlay.setAttribute("role", "group",);
  overlay.setAttribute("aria-label", t("battle.battleControls",),);

  const callbacks: BattleRenderCallbacks = {
    select: (id,) => {
      deps.selectedTargetId = deps.selectedTargetId === id ? null : id;
      rebuildFocus(deps,);
      render();
    },
    execute: (kind,) => {
      void executeAction(kind,);
    },
    toggleItems,
    executeItem: (item,) => {
      void dispatchItem(item,);
    },
  };

  overlay.append(renderHeader(deps.battle,),);
  if (deps.battle.summary) {
    overlay.append(renderBattleEndCard(deps.battle.summary,),);
  }

  // The turn-order strip is only meaningful while the battle is running.
  if (deps.battle.status === "active") {
    overlay.append(renderTurnOrder(deps.battle,),);
  }

  overlay.append(
    renderRoster(deps.battle, deps.selectedTargetId, callbacks,),
    // Explicit target picker: same selection state as the roster tiles, plus
    // defeated combatants surface as disabled options (tiles swallow clicks).
    renderTargetSelector(
      targetOptions(deps.battle,),
      deps.selectedTargetId,
      (id,) => callbacks.select(id,),
    ),
    renderActions(deps.battle, deps.itemsOpen, deps.selectedTargetId, callbacks,),
  );

  if (deps.itemsOpen) {
    const items = renderItems(deps.battle, callbacks,);
    if (items) { overlay.append(items,); }
  }

  // The battle log is only meaningful once the backend has delivered history.
  const log = renderBattleLog(deps.battle.log, deps.battle.id,);
  if (log) { overlay.append(log,); }

  // Focus the current cycle target once mounted.
  const active = deps.focusTargets[deps.focusedIndex];
  if (active) {
    const selector = active.type === "combatant"
      ? `[data-battle-id="${CSS.escape(active.id,)}"]`
      : active.type === "item"
      ? `[data-battle-item="${CSS.escape(active.id,)}"]`
      : `[data-battle-action="${active.kind}"]`;

    overlay.querySelector<HTMLElement>(selector,)?.focus();
  }

  container.append(overlay,);
}

// ── Action execution ───────────────────────────────────

/**
 * Preview an attack roll over the shipped `/api/battle/resolution/attack`
 * endpoint and surface it immediately; the authoritative resolution still
 * arrives through the chat command path.
 * @param targetId - The selected target's id
 */
async function previewAttack(targetId: string | null,): Promise<void> {
  if (!ctx) { return; }
  const battle = deps.battle;
  if (!battle || !targetId || battle.combatants.length === 0) { return; }
  // Mirror turn-order.ts: normalize an out-of-range turnIndex into the roster.
  const total = battle.combatants.length;
  const start = ((battle.turnIndex % total) + total) % total;
  const acting = battle.combatants[start];
  const target = battle.combatants.find((c,) => c.id === targetId);
  if (typeof acting?.attackBonus !== "number" || typeof target?.ac !== "number") { return; }

  const preview = await fetchAttackRollPreview({
    attackBonus: acting.attackBonus,
    targetAC: target.ac,
  },);

  if (!preview) { return; }

  ctx.notify?.(
    t("battle.attackRollPreview", {
      total: preview.total,
      ac: preview.targetAC,
      outcome: preview.outcome === "success" ? t("battle.rollSuccess",) : t("battle.rollFailure",),
    },),
  );
}

/**
 * @param kind
 */
async function executeAction(kind: BattleActionKind,): Promise<void> {
  if (!ctx) { return; }
  const battle = deps.battle;
  if (kind === "attack") {
    // Fire and forget: the preview must not gate the command dispatch.
    void previewAttack(deps.selectedTargetId,);
  }

  const command = battleCommandFor(kind, deps.selectedTargetId, battle?.combatants ?? [],);
  if (command) { await ctx.sendCommand(command,); }
}

/** Toggle the battle-item menu, then rebuild focus around its rows. */
function toggleItems(): void {
  deps.itemsOpen = !deps.itemsOpen;
  rebuildFocus(deps,);
  render();
}

/**
 * Use a battle item on the current selection, then close the item menu.
 * @param item - The item row that was activated
 */
async function dispatchItem(item: BattleItemView,): Promise<void> {
  if (!ctx) { return; }
  const command = battleItemCommandFor(item, deps.selectedTargetId, deps.battle?.combatants ?? [],);
  if (!command) { return; }
  deps.itemsOpen = false;
  rebuildFocus(deps,);
  render();
  await ctx.sendCommand(command,);
}
