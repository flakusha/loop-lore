// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { dispatchSessionsCommand, } from "../sessions-commands";
import { dispatchAssetReviewCommand, } from "./asset-review-commands";
import { dispatchBranchCommand, } from "./branch-commands";
import { dispatchCharacterCommand, } from "./characters-commands";
import { dispatchChatSettingsCommand, } from "./chat-settings-commands";
import { dispatchContentCommand, } from "./content-commands";
import { dispatchGameLocationCommand, } from "./game-location-commands";
import { dispatchGameStateCommand, } from "./game-state-commands";
import { dispatchInspectCommand, } from "./inspect-commands";
import { dispatchLifecycleCommand, } from "./lifecycle-commands";
import { dispatchMemoryCommand, } from "./memory-commands";
import { dispatchMessageToolsCommand, } from "./message-tools-commands";
import { dispatchPendingCommand, } from "./pending-message";
import { dispatchPlanningIvssCommand, } from "./planning-ivss-commands";
import { dispatchRagCommand, } from "./rag-config-commands";
import { dispatchRegenCommand, } from "./regen";
import { dispatchRpgCommand, } from "./rpg-commands";
import { dispatchRpgWorldCommand, } from "./rpg-world-commands";
import { dispatchSectionCommand, } from "./section-commands";
import { dispatchStoryCommand, } from "./story-commands";
import { dispatchTranslateCommand, } from "./translate-commands";
import { dispatchTurnCommand, } from "./turn-commands";
import type { ChatHost, } from "./types";
import { dispatchVideoCommand, } from "./video-commands";
import { dispatchVoiceNoteCommand, } from "./voice-note-commands";

/**
 * Route the HTTP-backed slash commands away from the message send path.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 * @returns whether the text was a handled command
 */
export async function routeClientCommand(host: ChatHost, text: string,): Promise<boolean> {
  if (text.startsWith("/video",)) { return dispatchVideoCommand(host, text,); }
  if (text.startsWith("/chars",)) { return dispatchCharacterCommand(host, text,); }
  if (text.startsWith("/archive",) || text.startsWith("/unarchive",) || text.startsWith("/export",)) {
    return dispatchLifecycleCommand(host, text,);
  }

  if (await dispatchTranslateCommand(host, text,)) { return true; }
  if (await dispatchSectionCommand(host, text,)) { return true; }
  if (await dispatchMemoryCommand(host, text,)) { return true; }
  if (text.startsWith("/sessions",)) { return dispatchSessionsCommand(host, text,); }
  if (text.startsWith("/turn",)) { return dispatchTurnCommand(host, text,); }
  if (text.startsWith("/inspect",)) { return dispatchInspectCommand(host, text,); }
  if (text.startsWith("/game-state",) || text.startsWith("/location-state",)) {
    return dispatchGameStateCommand(host, text,);
  }

  if (text.startsWith("/voice-note",) || text.startsWith("/transcribe",)) {
    return dispatchVoiceNoteCommand(
      host,
      text,
    );
  }

  if (text.startsWith("/rag-",)) { return dispatchRagCommand(host, text,); }
  if (
    text.startsWith("/quests",) || text.startsWith("/quest",) ||
    text.startsWith("/professions",) || text.startsWith("/skills",)
  ) {
    return dispatchRpgCommand(host, text,);
  }

  if (await dispatchPendingCommand(host, text,)) { return true; }
  if (await dispatchMessageToolsCommand(host, text,)) { return true; }
  if (await dispatchRegenCommand(host, text,)) { return true; }
  if (await dispatchChatSettingsCommand(host, text,)) { return true; }
  if (await dispatchAssetReviewCommand(host, text,)) { return true; }
  if (await dispatchContentCommand(host, text,)) { return true; }
  if (await dispatchRpgWorldCommand(host, text,)) { return true; }
  if (await dispatchPlanningIvssCommand(host, text,)) { return true; }
  if (await dispatchStoryCommand(host, text,)) { return true; }
  if (await dispatchGameLocationCommand(host, text,)) { return true; }
  return dispatchBranchCommand(host, text,);
}
