// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/search.ts
//
// /search — link to the omni-search page. No DB access, no LLM turn.

import { type CommandResult, registerCommand, } from "./registry";

const USAGE = "Usage: /search <query> — opens the search page (/views/search?q=…&in=…&chatId=…).";

registerCommand("search", (args, ctx,): CommandResult => {
  const query = args.join(" ",).trim();
  if (!query || query.startsWith("--",)) {
    return { systemMessage: USAGE, handled: true, };
  }

  const chatId = ctx.activeChat?.id ?? ctx.chatId;
  const link = `/views/search?q=${encodeURIComponent(query,)}&in=messages&chatId=${encodeURIComponent(chatId,)}`;
  return { systemMessage: `Open search: ${link}`, handled: true, };
}, { capabilities: ["read-chat",], },);
