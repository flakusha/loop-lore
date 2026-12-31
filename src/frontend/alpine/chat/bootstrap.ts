// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 280
// ── Chat page (chat.html) — reactive state object builder ────
import { chatActions, } from "../chat-actions";
import { gifPicker, } from "../chat-actions/gif-picker";
import { messageActions, } from "../chat-actions/message-actions";
import { promptAnalyzeActions, } from "../chat-actions/prompt-analyze";
import { promptImproveActions, } from "../chat-actions/prompt-improve";
import { turnSkipActions, } from "../chat-actions/turn-skip";
import { chatActivity, } from "../chat-activity";
import { chatBackgrounds, } from "../chat-backgrounds";
import { chatBattle, } from "../chat-battle";
import { chatBranches, } from "../chat-branches";
import { chatEditing, } from "../chat-editing";
import { chatFilters, } from "../chat-filters";
import { chatGenerations, } from "../chat-generations";
import { chatGroup, } from "../chat-group";
import { chatHarnessStatus, } from "../chat-harness-status";
import { chatInitImage, } from "../chat-init-image";
import { chatInvites, } from "../chat-invites";
import { chatKeynav, } from "../chat-keynav";
import { chatKeys, } from "../chat-keys";
import { chatLocation, } from "../chat-location";
import { chatManagement, } from "../chat-management";
import { chatMessages, } from "../chat-messages";
import { chatPanels, } from "../chat-panels";
import { chatParticipants, } from "../chat-participants";
import { chatPendingMessage, } from "../chat-pending-message";
import { chatPins, } from "../chat-pins";
import { chatProactive, } from "../chat-proactive";
import { chatPromptTemplate, } from "../chat-prompt-template";
import { chatQuickReplies, } from "../chat-quick-replies";
import { chatSections, } from "../chat-sections";
import { chatSectionsNav, } from "../chat-sections-nav";
import { chatSettings, } from "../chat-settings";
import { actorModelActions, } from "../chat-settings/actor-models";
import { chatSideChannels, } from "../chat-side-channels";
import { chatTouchGestures, } from "../chat-touch-gestures";
import { chatUtils, } from "../chat-utils";
import { chatVariants, } from "../chat-variants";
import { chatWritability, } from "../chat-writability";
import { attachValidateDraft, createComposerPreSend, } from "../composer-pre-send";
import { creationWizard, } from "../creation-wizard";
import { emojiAutocomplete, } from "../emoji-autocomplete";
import { emojiPicker, } from "../emoji-picker";
import { messageArchive, } from "../message-archive";
import { messageSearch, } from "../message-search";
import { messageTranslate, } from "../message-translate";
import type { AlpineState, ChatState, } from "../types";
import { worldChannels, } from "../world-channels";
import { chatInlineState, } from "./inline-state";
import { chatLifecycle, } from "./lifecycle";
import { chatMusicEmbed, } from "./music-embed";
import { chatWorld, } from "./world";

import "../chat-export"; // side-effect: registers window.exportChat
import "../chat-trace-inspector"; // side-effect: registers window.chatTraceInspector
import { messageBulk, } from "../chat-actions/message-bulk";
import { schedulingActions, } from "../chat-actions/scheduling";
import { chatBranchMerge, } from "../chat-branch-merge";
import { chatMusicLinks, } from "../chat-music-links";
import { chatPartySplit, } from "../chat-party-split";
import { chatStylePicker, } from "../chat-style-picker";
import { transitionPicker, } from "../chat-transition-picker";
import { slashAutocomplete, } from "../slash-autocomplete";
import { mergeReactiveSource, } from "./merge-reactive";

/** Build the chat page's reactive Alpine state (registry entry = chatState).
 * @returns The merged Alpine state for the chat page.
 */
export function chatState() {
  const state = {
    // ── Sub-module state + methods ──
    ...chatKeys,
    ...chatGroup,
    ...slashAutocomplete,
    ...emojiAutocomplete,
    ...emojiPicker,
    ...chatSettings,
    ...chatPromptTemplate,
    ...chatQuickReplies,
    ...chatBattle,
    ...chatPanels,
    ...chatHarnessStatus,
    ...chatProactive,
    ...creationWizard,

    ...chatWorld,

    // ── Sub-module methods ──
    ...chatKeys,
    ...chatFilters,
    ...chatGroup,
    ...chatSettings,
    ...chatBackgrounds,
    ...messageSearch,
    ...chatMessages,
    ...chatGenerations,
    ...chatPendingMessage,
    ...chatVariants,
    ...chatStylePicker,
    ...chatInitImage,
    ...chatActivity,
    ...chatManagement,
    ...chatEditing,
    ...chatActions,
    ...promptImproveActions,
    ...promptAnalyzeActions,
    ...gifPicker,
    ...turnSkipActions,
    ...schedulingActions,
    ...messageActions,
    ...messageBulk,
    ...transitionPicker,
    ...chatMusicEmbed,
    ...chatPins,
    ...chatMusicLinks,
    ...chatBranches,
    ...chatBranchMerge,
    ...chatPartySplit,
    ...messageArchive,
    ...messageTranslate,
    ...chatInvites,
    ...worldChannels,
    ...chatTouchGestures,
    ...chatKeynav,

    // Lifecycle must be last: sub-modules such as commandPalette also expose init().
    ...chatLifecycle,
  };

  // chatLocation + chatUtils + chatSections + chatSectionsNav declare `get`
  // accessors — plain spread would evaluate them once and freeze the result.
  mergeReactiveSource(state, chatLocation,);
  mergeReactiveSource(state, chatUtils,);
  mergeReactiveSource(state, chatSections,);
  mergeReactiveSource(state, chatSectionsNav,);
  // Composer pre-send declares getters (sendBlockedReason, sendGateHint,
  // turnSkipSuggested) — a plain spread evaluates them once at bootstrap
  // (activeChat still null) and freezes a stale "no_active_chat", permanently
  // disabling the send button (BUG-mobile-outbox-send-button-frozen-gate).
  mergeReactiveSource(state, attachValidateDraft(createComposerPreSend(),),);
  // chatParticipants declares getters (isGroupChat, filteredAvailableActors) —
  // a plain spread would freeze them, so merge descriptor-preserving.
  mergeReactiveSource(state, chatParticipants,);
  // chatSideChannels declares a getter (isGroupChat) — merge descriptor-preserving.
  mergeReactiveSource(state, chatSideChannels,);
  // chatInlineState declares filteredChats and currentChat getters —
  // preserve them instead of freezing their initial values via spread.
  mergeReactiveSource(state, chatInlineState,);
  // actorModelActions declares the _actorModelRows getter — a plain spread
  // (as in chatSettings) would freeze it to a static empty array.
  mergeReactiveSource(state, actorModelActions,);
  // chatWritability declares the canWriteToChat getter — merge descriptor-preserving.
  mergeReactiveSource(state, chatWritability,);

  // Object-valued slice fields spread by reference; claim per-instance copies
  // so two chat components cannot share image-variant state.
  (state as unknown as { initMediaVariants?: () => void }).initMediaVariants?.();

  return state as unknown as AlpineState<ChatState>;
}
