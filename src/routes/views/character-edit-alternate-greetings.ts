// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Alternate Greetings section — character edit form.
 *
 * Server-rendered rows carry the saved values so reload/no-JS shows them;
 * `pages/characters-edit-alternate-greetings.ts` wires add/reorder/delete
 * and saveCharacterEdit reads the textareas into the PUT body.
 */

import { CONSTRAINTS, } from "../../characters/validator/constants";
import { escapeHtml, } from "./escape-html";

const MAX_ITEMS = CONSTRAINTS["alternate_greetings"]?.maxItems ?? 10;
const MAX_ITEM_LENGTH = CONSTRAINTS["alternate_greetings"]?.maxItemLength ?? 5000;

/**
 * @param greeting - saved greeting text
 * @param index - zero-based row index for the aria label
 * @returns one editable row HTML
 */
function greetingRow(greeting: string, index: number,): string {
  return `          <div class="alt-greeting-row" data-testid="alternate-greeting-row" style="display:flex;gap:var(--space-2);align-items:flex-start;margin-bottom:var(--space-2)">
            <textarea class="form-input form-textarea alt-greeting-input" rows="3" maxlength="${MAX_ITEM_LENGTH}" aria-label="Alternate greeting ${
    index + 1
  }">${escapeHtml(greeting,)}</textarea>
            <div style="display:flex;flex-direction:column;gap:var(--space-1)">
              <button type="button" class="btn btn-ghost btn-sm alt-greeting-move-up" aria-label="Move greeting up" title="Move up">↑</button>
              <button type="button" class="btn btn-ghost btn-sm alt-greeting-move-down" aria-label="Move greeting down" title="Move down">↓</button>
              <button type="button" class="btn btn-danger btn-sm alt-greeting-remove" aria-label="Delete greeting" title="Delete">✕</button>
            </div>
          </div>`;
}

/**
 * Repeatable alternate-greeting editor.
 * @param greetings - saved alternate greetings in order
 * @param nonceAttr - CSP nonce attribute for the inline init script ("" in tests)
 * @returns the section HTML
 */
export function alternateGreetingsSection(greetings: string[], nonceAttr: string,): string {
  const rows = greetings.map((greeting, index,) => greetingRow(greeting, index,)).join("\n",);
  return `        <div class="form-group" id="edit-alt-greetings" data-testid="alternate-greetings-editor">
          <label class="form-label">Alternate Greetings</label>
          <div id="edit-alt-greeting-rows" data-testid="alternate-greetings-list">${rows}</div>
          <button type="button" class="btn btn-secondary btn-sm" id="edit-add-alt-greeting" data-testid="add-alternate-greeting"${
    greetings.length >= MAX_ITEMS ? " disabled" : ""
  }>+ Add Alternate Greeting</button>
          <p class="form-hint" style="color:var(--text-secondary)">Up to ${MAX_ITEMS} alternate greetings, ${MAX_ITEM_LENGTH} characters each. Shown in the new-chat greeting picker and saved to the character card.</p>
          <script${nonceAttr}>
            if (typeof globalThis.initAlternateGreetings === 'function') { globalThis.initAlternateGreetings(); }
          </script>
        </div>`;
}
