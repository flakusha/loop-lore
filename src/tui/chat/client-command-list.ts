// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Local slash-command descriptors advertised alongside server commands. */
import type { CommandDescriptor, } from "./api";
import { GROUP_COMMANDS, } from "./group-commands";
import { INSPECT_COMMANDS, } from "./inspect-commands";
import { MESSAGE_TOOLS_COMMANDS, } from "./message-tools-commands";
import { MODERATION_COMMANDS, } from "./moderation-commands";
import { REGEN_COMMANDS, } from "./regen";
import { RPG_COMMANDS, } from "./rpg-commands";
import { TURN_COMMANDS, } from "./turn-commands";

export const CLIENT_COMMANDS: CommandDescriptor[] = [
  ...GROUP_COMMANDS,
  ...MODERATION_COMMANDS,
  ...MESSAGE_TOOLS_COMMANDS,
  ...RPG_COMMANDS,
  ...INSPECT_COMMANDS,
  ...TURN_COMMANDS,
  ...REGEN_COMMANDS,
];
