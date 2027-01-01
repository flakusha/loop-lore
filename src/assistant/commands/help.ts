// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { sys, } from "./i18n/system-message";
import { getCommandRequirement, listCommands, registerCommand, satisfiesRole, } from "./registry";

registerCommand("help", (_args, ctx,) => {
  const cmds = listCommands().filter((name,) => {
    const required = getCommandRequirement(name,);
    if (!required) { return true; }
    return ctx.roleInChat ? satisfiesRole(ctx.roleInChat, required,) : true;
  },);

  const commands = Array.from(cmds, (c,) => `- \`/${c}\``,).join("\n",);
  return sys("assistant.help.list", { commands, },);
}, { capabilities: ["read-chat",], },);
