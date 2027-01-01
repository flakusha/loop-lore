// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ordered registry of prompt sections — the single source of truth for prompt
 * assembly order. Add a section: create a builder under ./sections and add it
 * here. The orchestrator runs them in this exact order.
 */
import { actorGrowthSection, } from "./sections/actor-growth";
import { actorHeaderSection, } from "./sections/actor-header";
import { assistantPersonalitySection, } from "./sections/assistant-personality";
import { authorNoteSection, } from "./sections/author-note";
import { carriageSection, } from "./sections/carriage";
import { chatHistorySection, } from "./sections/chat-history";
import { contextFilesSection, } from "./sections/context-files";
import { customInstructionsSection, } from "./sections/custom-instructions";
import { dynamicContextSection, } from "./sections/dynamic-context";
import { emotionAvatarSection, } from "./sections/emotion-avatar";
import { eventSection, } from "./sections/events";
import { examplesSection, } from "./sections/examples";
import { externalToolsSection, } from "./sections/external-tools";
import { gameStateSection, } from "./sections/game-state";
import { gmNotesSection, } from "./sections/gm-notes";
import { groupParticipantsSection, } from "./sections/group-participants";
import { groupTalkativitySection, } from "./sections/group-talkativity";
import { interactionContextSection, } from "./sections/interaction-context";
import { internalTraitsSection, } from "./sections/internal-traits";
import { itemsSection, } from "./sections/items";
import { loreSection, } from "./sections/lore";
import { memorySection, } from "./sections/memories";
import { npcMemoriesSection, } from "./sections/npc-memories";
import { nsfwContextSection, } from "./sections/nsfw-context";
import { nsfwPolicySection, } from "./sections/nsfw-policy";
import { outfitContextSection, } from "./sections/outfit-context";
import { outputLanguageSection, } from "./sections/output-language";
import { styleSection, } from "./sections/output-style";
import { pluginAgentRoleSection, } from "./sections/plugin-agent-role";
import { pluginPromptSection, } from "./sections/plugin-prompt";
import { postHistorySection, } from "./sections/post-history";
import { ragContextSection, } from "./sections/rag-context";
import { recentEventsSection, } from "./sections/recent-events";
import { storyContextSection, } from "./sections/story-context";
import { systemSection, } from "./sections/system";
import { taskClarificationSection, } from "./sections/task-clarification";
import { travelSection, } from "./sections/travel";
import { turnSkipAbsenceSection, } from "./sections/turn-skip-absence";
import { userPersonaSection, } from "./sections/user-persona";
import { validationHarnessSection, } from "./sections/validation-harness";
import type { SectionBuilder, } from "./types";

export const PROMPT_SECTIONS: SectionBuilder[] = [
  systemSection,
  // JIT repo context: returns [] unless the repo-access tier is enabled and
  // the chat supplied workspace-relative context paths — existing chats stay
  // byte-identical.
  contextFilesSection,
  // Validation-subject instruction (llm_only / llm_only_group variants).
  // build() returns [] until gm_config.validation.harness is configured.
  validationHarnessSection,
  styleSection,
  taskClarificationSection,
  nsfwPolicySection,
  // NSFW context block (intimacy/arousal/desire). Sits with the policy block;
  // enabled() gates it off entirely for non-NSFW chats, so toggle-off stays
  // byte-identical.
  nsfwContextSection,
  authorNoteSection,
  customInstructionsSection,
  actorHeaderSection,
  pluginAgentRoleSection,
  // Opt-in rtk/lean-ctx catalog; emits nothing unless external tools are enabled.
  externalToolsSection,
  // Assistant personality voice (epic-character-multi-personality). Sits with
  // the assistant-identity blocks so the chosen preset/character voice lands
  // next to the agent role it colors. Emits nothing for server-default chats.
  assistantPersonalitySection,
  // Chat content-language directive (FEAT-language-selection-three-level).
  // Sits with the voice/identity blocks; build() returns [] unless the chat
  // set gm_config.contentLanguage (read-through autoTranslateLang), so unset
  // chats stay byte-identical.
  outputLanguageSection,
  groupParticipantsSection,
  groupTalkativitySection,
  userPersonaSection,
  emotionAvatarSection,
  outfitContextSection,
  internalTraitsSection,
  actorGrowthSection,
  loreSection,
  memorySection,
// hint: Logic changed on both sides. Requires understanding intent of each change.
  // NPC memories (`npc_memories`): speaker's own private+shared rows plus
  // shared rows of other present NPCs, world-scoped. Emits nothing when no
  // eligible rows, so prompts without NPC memories stay byte-identical.
  npcMemoriesSection,
  // Retrieved chat-scoped RAG documents; emits nothing (byte-identical
  // prompt) when the store has no hit for the latest user turn.
  ragContextSection,
  // Plugin prompt interceptors (append-only contributions). Sits with the
  // other retrieved-context sections; emits nothing when none are registered.
  pluginPromptSection,
  eventSection,
  storyContextSection,
  travelSection,
  gmNotesSection,
  // Hidden carriage TOML block (epic-hidden-carriage-context). Runs
  // unconditionally like gmNotes: build() returns [] unless the chat
  // opted in via gm_config.carriageEnabled, so toggle-off stays
  // byte-identical.
  carriageSection,
  // Game canvas state emission + snapshot summary (TASK-game-canvas).
  // Sits with the steering block near gmNotes so layout-emission rules
  // travel with other scene directives.
  gameStateSection,
  // Carried + visible items context (item-mechanics wave). Emits nothing
  // (byte-identical prompt) when the actor carries nothing and the location
  // shows nothing.
  itemsSection,
  // Turn-skip absence contract (TASK-turn-skip-gm-absence-contract). Sits
  // next to gmNotes so the LLM sees the hold/advance rules in the same
  // steering block as other GM-only directives; turns into an empty
  // section when no skip events are in the recent log.
  turnSkipAbsenceSection,
  examplesSection,
  chatHistorySection,
  // Volatile turn context follows the append-only conversation prefix so
  // timestamp/event/interaction churn cannot invalidate cached history.
  dynamicContextSection,
  recentEventsSection,
  interactionContextSection,
  // postHistorySection is rendered as `role: "user"` (not "system"), so it
  // is NOT spliced to the front by `reorderPromptMessages`. Placed AFTER
  // chat history so the post-history instructions land at the end of the
  // assembled messages — matching the documented SillyTavern semantics
  // ("instructions appended after chat history") and the intent stated in
  // sections/post-history.ts.
  postHistorySection,
];
