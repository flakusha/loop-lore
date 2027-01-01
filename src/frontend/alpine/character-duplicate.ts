// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character duplicate prefill (W05). The Character Info panel starts the
 * existing `/duplicate` workflow in the chat composer instead of adding a
 * second duplicate mutation path: the command's preview/validation and the
 * chat-scoped create-entity confirm still govern creation.
 */

/**
 * Build the composer text for the existing `/duplicate` command.
 * @param characterId - source actor id
 * @returns the command with a trailing space so `--as <name>` can follow
 */
export function duplicateCharacterCommand(characterId: string,): string {
  return `/duplicate character ${characterId} `;
}

/**
 * Put `text` in the chat composer, focus it, and notify Alpine.
 * @param text - composer text to insert
 * @param doc - document to query (injectable for tests)
 * @returns false when the composer is not mounted
 */
export function prefillComposer(text: string, doc: Document = document,): boolean {
  const input = doc.querySelector<HTMLTextAreaElement>("[data-testid=message-input]",);
  if (!input) { return false; }
  input.value = text;
  input.focus();
  input.dispatchEvent(new Event("input", { bubbles: true, },),);
  return true;
}

/**
 * Alpine scope for the Duplicate… action beside the character identity.
 * @returns the panel action state
 */
export function characterDuplicatePrefill() {
  return {
    /**
     * Prefill the duplicate command for a character.
     * @param characterId - source actor id
     * @returns true when the composer received the command
     */
    prefillDuplicate(characterId: string,): boolean {
      if (!characterId) { return false; }
      return prefillComposer(duplicateCharacterCommand(characterId,),);
    },
  };
}
