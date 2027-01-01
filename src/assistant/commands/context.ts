// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/context.ts
//
// /context — show current context window info.

import { sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("context", (_args, ctx,): CommandResult => {
  const msgCount = ctx.messages?.length ?? 0;
  const chatName = ctx.activeChat?.id ?? "unknown";
  const charName = ctx.currentCharacter?.display_name || ctx.currentCharacter?.name || "none";

  return sys("assistant.context.info", { chat: chatName, character: charName, count: msgCount, },);
}, { capabilities: ["read-chat", "read-character",], },);
