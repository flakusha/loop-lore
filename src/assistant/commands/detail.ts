// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/detail.ts
//
// /detail — set message detail level (immersion, basic, detailed).

import { sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("detail", (args,): CommandResult => {
  const level = (args[0] || "").toLowerCase();
  const validLevels = ["immersion", "basic", "detailed",];
  if (!validLevels.includes(level,)) {
    return sys("assistant.detail.usage",);
  }

  return {
    action: "set-detail-level",
    actionPayload: { level, },
    handled: true,
  };
}, { capabilities: ["write-chat",], },);
