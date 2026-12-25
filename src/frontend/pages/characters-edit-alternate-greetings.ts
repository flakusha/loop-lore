// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Alternate-greeting editor controls (character edit form).
 *
 * The server renders saved rows; this module wires add/reorder/delete and
 * lets saveCharacterEdit collect the values from the textareas. DOM is the
 * source of truth so no separate state can drift from what the user sees.
 */

import { CONSTRAINTS, } from "../../characters/validator/constants";

const ALT_GREETINGS = CONSTRAINTS["alternate_greetings"];
export const MAX_ALTERNATE_GREETINGS = ALT_GREETINGS?.maxItems ?? 10;
export const MAX_ALTERNATE_GREETING_LENGTH = ALT_GREETINGS?.maxItemLength ?? 5000;

/**
 * Read the current greeting inputs in DOM order, dropping blank rows.
 * Returns undefined when the editor is absent so older markup leaves the
 * stored column untouched.
 * @returns greeting list or undefined when no editor is rendered
 */
export function readAlternateGreetings(): string[] | undefined {
  if (!document.querySelector("#edit-alt-greeting-rows",)) { return undefined; }
  if (typeof document.querySelectorAll !== "function") { return undefined; }
  const inputs = document.querySelectorAll<HTMLTextAreaElement>(".alt-greeting-input",);
  return Array.from(inputs, (input,) => input.value,).filter((value,) => value.trim() !== "");
}

/**
 * @param className - extra button classes
 * @param label - accessible label
 * @param title - hover title
 * @param glyph - visible button text
 * @returns button element
 */
function actionButton(className: string, label: string, title: string, glyph: string,): HTMLButtonElement {
  const button = document.createElement("button",);
  button.type = "button";
  button.className = `btn ${className}`;
  button.setAttribute("aria-label", label,);
  button.title = title;
  button.textContent = glyph;
  return button;
}

/** Build an empty editable greeting row. */
function createGreetingRow(): HTMLElement {
  const row = document.createElement("div",);
  row.className = "alt-greeting-row";
  row.setAttribute("data-testid", "alternate-greeting-row",);
  row.style.cssText = "display:flex;gap:var(--space-2);align-items:flex-start;margin-bottom:var(--space-2)";

  const textarea = document.createElement("textarea",);
  textarea.className = "form-input form-textarea alt-greeting-input";
  textarea.rows = 3;
  textarea.maxLength = MAX_ALTERNATE_GREETING_LENGTH;
  textarea.setAttribute("aria-label", "Alternate greeting",);

  const actions = document.createElement("div",);
  actions.style.cssText = "display:flex;flex-direction:column;gap:var(--space-1)";
  actions.append(
    actionButton("btn-ghost btn-sm alt-greeting-move-up", "Move greeting up", "Move up", "↑",),
    actionButton("btn-ghost btn-sm alt-greeting-move-down", "Move greeting down", "Move down", "↓",),
    actionButton("btn-danger btn-sm alt-greeting-remove", "Delete greeting", "Delete", "✕",),
  );

  row.append(textarea, actions,);
  return row;
}

/**
 * Wire the add button and delegated row actions. No-op when the form is not
 * present; safe to call repeatedly (the list element carries a wired marker).
 */
export function initAlternateGreetings(): void {
  const list = document.querySelector<HTMLElement>("#edit-alt-greeting-rows",);
  const addButton = document.querySelector<HTMLButtonElement>("#edit-add-alt-greeting",);
  if (!list || !addButton) { return; }
  if (list.dataset["alternateGreetingsWired"] === "1") { return; }
  list.dataset["alternateGreetingsWired"] = "1";

  const rowCount = () => list.querySelectorAll(".alt-greeting-row",).length;
  const syncAddButton = () => {
    addButton.disabled = rowCount() >= MAX_ALTERNATE_GREETINGS;
  };

  addButton.addEventListener("click", () => {
    if (rowCount() >= MAX_ALTERNATE_GREETINGS) { return; }
    list.appendChild(createGreetingRow(),);
    syncAddButton();
  },);

  list.addEventListener("click", (event,) => {
    const target = event.target as Element | null;
    const button = (target && typeof target.closest === "function" ? target.closest("button",) : null) as
      | HTMLElement
      | null;

    const row = (button && typeof button.closest === "function" ? button.closest(".alt-greeting-row",) : null) as
      | HTMLElement
      | null;

    if (!button || !row || row.parentElement !== list) { return; }

    if (button.classList.contains("alt-greeting-remove",)) {
      row.remove();
      syncAddButton();
      return;
    }

    if (button.classList.contains("alt-greeting-move-up",)) {
      const previous = row.previousElementSibling as HTMLElement | null;
      if (previous) { list.insertBefore(row, previous,); }
      return;
    }

    if (button.classList.contains("alt-greeting-move-down",)) {
      const next = row.nextElementSibling as HTMLElement | null;
      if (next) { list.insertBefore(next, row,); }
    }
  },);

  syncAddButton();
}

(globalThis as Record<string, unknown>).initAlternateGreetings = initAlternateGreetings;
