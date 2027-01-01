// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/ooc.ts
//
// /ooc — send an out-of-character message.

import { sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("ooc", (args,): CommandResult => {
  if (args.length === 0) {
    return sys("assistant.ooc.usage",);
  }

  return sys("assistant.ooc.message", { text: args.join(" ",), }, { action: "inject-ooc", },);
}, { capabilities: ["write-chat",], },);
