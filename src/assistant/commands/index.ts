// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/index.ts
//
// Command system barrel — registers all commands and re-exports registry.
import "./adapt";
import "./agency";
import "./analyze";
import "./apply";
import "./assets";
import "./attack";
import "./avatar";
import "./battle";
import "./caption";
import "./characters-access";
import "./characters-update";
import "./clone";
import "./context";
import "./create";
import "./debug";
import "./detail";
import "./dice";
import "./doctor";
import "./duplicate";
import "./external-tools";
import "./gm-guidance";
import "./harness-turn";
import "./harness-verbs";
import "./heal";
import "./help";
import "./image";
import "./imgedit";
import "./impersonate";
import "./import";
import "./improve";
import "./interaction";
import "./items";
import "./items-instance";
import "./items-update";
import "./link";
import "./locations";
import "./locations-update";
import "./lore";
import "./modify";
import "./music";
import "./narrate";
import "./ooc";
import "./poll";
import "./quest";
import "./rag";
import "./rag-decompose";
import "./rag-preview";
import "./regen";
import "./reroll-emotion";
import "./reunite";
import "./review";
import "./rewrite";
import "./search";
import "./sfx";
import "./split";
import "./stats";
import "./summarize";
import "./timeline";
import "./translate";
import "./video";
import "./voice";
import "./whatif";
import "./workflow";
import "./worlds-access";
import "./worlds-mutate";

export { parseCommand, } from "../command-parser";
export type { ParsedCommand, } from "../command-parser";
export { formatDiceResult, handleRollCommand, parseDiceNotation, rollDice, rollDie, } from "./dice";
export type { DiceResult, DieRoll, } from "./dice";
export {
  getCommand,
  getCommandRequirement,
  listAllCommands,
  listCommandCapabilityManifest,
  listCommands,
  registerCommand,
  satisfiesRole,
} from "./registry";
export type {
  CommandCapabilityManifestEntry,
  CommandContext,
  CommandHandler,
  CommandOptions,
  CommandResult,
} from "./registry";
