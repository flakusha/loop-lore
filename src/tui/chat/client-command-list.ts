// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/** Local slash-command descriptors advertised alongside server commands. */
import { SESSIONS_COMMANDS, } from "../sessions-commands";
import type { CommandDescriptor, } from "./api";
import { ASSET_REVIEW_COMMANDS, } from "./asset-review-commands";
import { CHAT_SETTINGS_SECURITY_COMMANDS, } from "./chat-settings-commands";
import { CONTENT_COMMANDS, } from "./content-commands";
import { GAME_LOCATION_COMMANDS, } from "./game-location-commands";
import { GAME_STATE_COMMANDS, } from "./game-state-commands";
import { GROUP_COMMANDS, } from "./group-commands";
import { INSPECT_COMMANDS, } from "./inspect-commands";
import { LIFECYCLE_COMMANDS, } from "./lifecycle-commands";
import { MEMORY_COMMANDS, } from "./memory-commands";
import { MESSAGE_TOOLS_COMMANDS, } from "./message-tools-commands";
import { MODERATION_COMMANDS, } from "./moderation-commands";
import { PLANNING_IVSS_COMMANDS, } from "./planning-ivss-commands";
import { RAG_COMMANDS, } from "./rag-config-commands";
import { REGEN_COMMANDS, } from "./regen";
import { RPG_COMMANDS, } from "./rpg-commands";
import { RPG_WORLD_COMMANDS, } from "./rpg-world-commands";
import { SECTION_COMMANDS, } from "./section-commands";
import { STORY_COMMANDS, } from "./story-commands";
import { TRANSLATE_COMMANDS, } from "./translate-commands";
import { TURN_COMMANDS, } from "./turn-commands";
import { VIDEO_COMMANDS, } from "./video-commands";
import { VOICE_NOTE_COMMANDS, } from "./voice-note-commands";

/** Commands handled directly by the TUI chat widget. */
export const LOCAL_CHAT_COMMANDS: CommandDescriptor[] = [
  { name: "image", descriptionKey: "commands.image", },
  { name: "upload", descriptionKey: "commands.upload", },
  { name: "gen", descriptionKey: "commands.gen", },
  { name: "quota", descriptionKey: "commands.quota", },
  { name: "assets", descriptionKey: "commands.assets", },
  { name: "asset-delete", descriptionKey: "commands.assetDelete", },
  { name: "delasset", descriptionKey: "commands.assetDelete", },
];

export const CLIENT_COMMANDS: CommandDescriptor[] = [
  ...LOCAL_CHAT_COMMANDS,
  ...MEMORY_COMMANDS,
  ...LIFECYCLE_COMMANDS,
  ...GROUP_COMMANDS,
  ...MODERATION_COMMANDS,
  ...MESSAGE_TOOLS_COMMANDS,
  ...RPG_COMMANDS,
  ...INSPECT_COMMANDS,
  ...TURN_COMMANDS,
  ...REGEN_COMMANDS,
  ...VIDEO_COMMANDS,
  ...SESSIONS_COMMANDS,
  ...SECTION_COMMANDS,
  ...TRANSLATE_COMMANDS,
  ...VOICE_NOTE_COMMANDS,
  ...RAG_COMMANDS,
  ...GAME_STATE_COMMANDS,
  ...CHAT_SETTINGS_SECURITY_COMMANDS,
  ...CONTENT_COMMANDS.filter((cmd,) => cmd.name !== "rag-docs"),
  ...ASSET_REVIEW_COMMANDS,
  ...RPG_WORLD_COMMANDS,
  ...PLANNING_IVSS_COMMANDS,
  ...STORY_COMMANDS,
  ...GAME_LOCATION_COMMANDS,
  { name: "branch", descriptionKey: "commands.branch", },
  { name: "chars", descriptionKey: "commands.chars", },
];
