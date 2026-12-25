// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle panel — target selection UI.
 */

import type { BattleView, } from "./commands.js";

export interface TargetOption {
  id: string;
  name: string;
  disabled?: boolean;
}

export function renderTargetSelector(
  targets: TargetOption[],
  selectedId: string | null,
  onSelect: (id: string,) => void,
): HTMLElement {
  const list = document.createElement("div",);
  list.className = "battle-target-selector";
  list.setAttribute("role", "radiogroup",);
  list.setAttribute("aria-label", "Select target",);

  for (const target of targets) {
    const btn = document.createElement("button",);
    btn.type = "button";
    btn.className = "battle-target";
    btn.dataset.targetId = target.id;
    btn.textContent = target.name;
    btn.disabled = target.disabled ?? false;
    if (selectedId === target.id) {
      btn.classList.add("is-selected",);
      btn.setAttribute("aria-checked", "true",);
    } else {
      btn.setAttribute("aria-checked", "false",);
    }

    btn.setAttribute("role", "radio",);
    btn.addEventListener("click", () => {
      if (!btn.disabled) { onSelect(target.id,); }
    },);

    list.append(btn,);
  }

  return list;
}

/**
 * Roster mapped to single-target picker options: every combatant is an
 * option, defeated ones visibly disabled, the acting combatant named as the
 * self-target. The engine has no multi-target verbs, so no area option exists.
 * @param battle - The battle whose roster supplies the options
 * @returns Picker options in roster order
 */
export function battleTargetOptions(battle: BattleView,): TargetOption[] {
  const acting = battle.combatants[battle.turnIndex] ?? null;
  return Array.from(battle.combatants, (c,) => ({
    id: c.id,
    name: c.id === acting?.id ? `${c.name} (acting)` : c.name,
    disabled: c.hp <= 0,
  }),);
}
