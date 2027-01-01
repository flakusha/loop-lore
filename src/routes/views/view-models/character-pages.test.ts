// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  buildCharacterChatListViewModel,
  buildCharacterChatViewModel,
  buildCharacterEditViewModel,
} from "./character-pages";

describe("buildCharacterChatListViewModel", () => {
  test("carries the raw slug and the Chats title", () => {
    expect(buildCharacterChatListViewModel({ slug: "aria", },),).toEqual({ slug: "aria", title: "aria — Chats", },);
  });

  test("preserves raw unescaped text verbatim (escaping is the renderer's job)", () => {
    expect(buildCharacterChatListViewModel({ slug: 'a<b>&"c', },).slug,).toBe('a<b>&"c',);
  });
});

describe("buildCharacterChatViewModel", () => {
  test("carries slug, chatId and the Chat title", () => {
    expect(buildCharacterChatViewModel({ slug: "aria", chatId: "chat-1", },),).toEqual({
      slug: "aria",
      chatId: "chat-1",
      title: "aria — Chat",
    },);
  });
});

describe("buildCharacterEditViewModel", () => {
  test("carries the character id and the Edit Character title", () => {
    expect(buildCharacterEditViewModel({ characterId: "actor-1", },),).toEqual({
      characterId: "actor-1",
      title: "Edit Character",
    },);
  });
});
