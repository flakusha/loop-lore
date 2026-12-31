// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Local slash-command descriptors advertised alongside server commands. */
import { SESSIONS_COMMANDS, } from "../sessions-commands";
import type { CommandDescriptor, } from "./api";
import { GROUP_COMMANDS, } from "./group-commands";
import { LIFECYCLE_COMMANDS, } from "./lifecycle-commands";
import { MEMORY_COMMANDS, } from "./memory-commands";
import { MESSAGE_TOOLS_COMMANDS, } from "./message-tools-commands";
import { MODERATION_COMMANDS, } from "./moderation-commands";
import { SECTION_COMMANDS, } from "./section-commands";
import { TRANSLATE_COMMANDS, } from "./translate-commands";
import { VIDEO_COMMANDS, } from "./video-commands";

export const CLIENT_COMMANDS: CommandDescriptor[] = [
  ...GROUP_COMMANDS,
  ...MODERATION_COMMANDS,
  ...MESSAGE_TOOLS_COMMANDS,
  ...SESSIONS_COMMANDS,
  ...SECTION_COMMANDS,
  ...TRANSLATE_COMMANDS,
  ...VIDEO_COMMANDS,
  ...MEMORY_COMMANDS,
  ...LIFECYCLE_COMMANDS,
];
