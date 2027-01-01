// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * UI Store — single source of truth for all UI toggle/modal state.
 *
 * Every `$store.ui.*` property used in HTML templates MUST be declared here.
 * Both vendor.ts (primary init) and htmx.ts (safety net) import this object.
 *
 * To add a new UI toggle:
 *   1. Add the property here with its default value
 *   2. Use it in HTML via `$store.ui.yourProperty`
 *   3. No other file needs updating — vendor.ts + htmx.ts pick it up automatically
 */

import type { ChatBranchRow, } from "../alpine/chat-types/branches-state";
export const uiStoreDefinition: Record<string, unknown> = {
  // ── Sidebar / panels ─────────────────────────────────
  showChatList: false,
  showGallery: false,
  showCharacterInfo: false,
  showMemoryPanel: false,
  showSectionsPanel: false,
  showBackgroundPanel: false,
  showLocationPanel: false,
  showMusicLinksPanel: false,

  // ── Modals ───────────────────────────────────────────
  showUploadModal: false,
  showImportForm: false,
  showCreateForm: false,
  showEditModal: false,
  showPreviewModal: false,
  showChatSettings: false,
  showRenameModal: false,
  showPersonaForm: false,

  // ── State flags ──────────────────────────────────────
  hasActiveChat: false,
  userRole: "member",
  showGmPanel: false,
  showParticipants: false,
  showGmGuidance: false,
  showQuestLog: false,
  showSideChannels: false,
  // ── Unified GM & Assistant panel (C1 remainder) — active tab ──
  gmAssistantTab: "shadow",
  // ── Side-channels (C1) ───────────────────────────────
  sideChannels: [] as {
    id: string;
    name: string;
    type: string;
    mode: string;
    created_by: string;
    world_id: string | null;
    created_at: string;
    updated_at: string;
  }[],
  newSideChannelName: "",

  // ── Conversation branches (FEAT-047) ───────────────────
  showBranchMenu: false,
  branches: [] as ChatBranchRow[],
  branchesNextCursor: null as string | null,
  branchesLoadingMore: false,
  branchesChatId: null as string | null,
  // ── Branch merge wizard (FEA-2026-047) ──────────────────
  mergeModalOpen: false,
  // Sources selected by the caller (branch panel / context menu); the wizard
  // modal seeds its local state from here when it opens (BUG-1476e6d).
  mergeSources: [] as import("../alpine/chat-types/merge-state").MergeSourceTip[],
  // ── Transition-mode picker (location-transition remainder) ──
  showTransitionPicker: false,
  transitionDestinationId: "",
  transitionLocations: [] as { id: string; name: string }[],
  transitionBusy: false,
  // ── Export chat (header dropdown) ──
  showExportMenu: false,

  // ── Active entity refs ───────────────────────────────
  activePersona: null,

  // ── TASK-025 overlay stack (banner + ticker text) ──
  banner: "",
  ticker: "",
};
