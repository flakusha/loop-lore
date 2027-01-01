// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/debug.ts
//
// /debug — toggle prompt debug view.

import { ChatParticipantRole, } from "../../db/enums";
import { sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("debug", (): CommandResult => {
  return sys("assistant.debug.toggling", undefined, { action: "toggle-debug-view", },);
}, { requiredRole: ChatParticipantRole.Owner, capabilities: ["read-chat",], },);
