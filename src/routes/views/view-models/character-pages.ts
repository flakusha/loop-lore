// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * View-models for the character shell pages in `view-serving.ts`
 * (`/character/:slug`, `/character/:slug/:chatId`, `/characters/:id/edit`).
 *
 * The builders are pure: route params in, plain JSON-able data out. Raw,
 * unescaped values — `serveCharacterChatList`/`serveCharacterEdit` still
 * encode + escape when they substitute into the template, so the HTML and
 * the JSON branch cannot drift.
 */

/** `/character/:slug` — the character's chat list shell. */
export interface CharacterChatListViewModel {
  slug: string;
  title: string;
}

/** `/character/:slug/:chatId` — one chat shell. `chatId` is not substituted into the template today; it rides along for JSON clients. */
export interface CharacterChatViewModel {
  slug: string;
  chatId: string;
  title: string;
}

/** `/characters/:id/edit` — the character edit shell. */
export interface CharacterEditViewModel {
  characterId: string;
  title: string;
}

/**
 * @param slug - the character slug from the route
 * @returns the view-model the HTML renderer and the JSON branch share
 */
export function buildCharacterChatListViewModel(
  { slug, }: { slug: string },
): CharacterChatListViewModel {
  return { slug, title: `${slug} — Chats`, };
}

/**
 * @param slug - the character slug from the route
 * @param chatId - the chat id from the route
 * @returns the view-model the HTML renderer and the JSON branch share
 */
export function buildCharacterChatViewModel(
  { slug, chatId, }: { slug: string; chatId: string },
): CharacterChatViewModel {
  return { slug, chatId, title: `${slug} — Chat`, };
}

/**
 * @param characterId - the actor id from the route
 * @returns the view-model the HTML renderer and the JSON branch share
 */
export function buildCharacterEditViewModel(
  { characterId, }: { characterId: string },
): CharacterEditViewModel {
  return { characterId, title: "Edit Character", };
}
