// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 303

export type {
  ChatPinRow,
  ChatState,
  GenerationDetail,
  GmConfig,
  GmGuidance,
  GmParticipant,
  GmTurnPriority,
  GroupedMessage,
  LinkPreviewEntry,
  LinkPreviewState,
  Message,
  MessageAttachment,
  MessagePoll,
  MovementEvent,
  WorldChannelChat,
} from "./chat-types";
export type {
  AuditAction,
  AuditEntry,
  EquipmentSlot,
  MemoryEntry,
  MemoryPanelState,
  ProfessionView,
  RpgQuestionInputKind,
  RpgQuestionOptionView,
  RpgQuestionPendingAnswer,
  RpgQuestionView,
  RpgStats,
  SkillFeedback,
  SkillView,
  StatusEffect,
} from "./chat-types";
export type { WorldEditState, } from "./world-types";

/**
 * Alpine.js Component Types
 *
 * Only chat page uses Alpine now. All other pages use vanilla JS + HTMX.
 */

/** */
export interface AlpineMagicThis {
  $dispatch(event: string, detail?: unknown,): void;
  $nextTick(callback?: () => void,): Promise<void>;
  $refs: Record<string, HTMLElement>;
  $el: HTMLElement;
}

/** */
export type AlpineState<T,> = T & ThisType<T & AlpineMagicThis>;

/** */
export interface GalleryAsset {
  id: string;
  name?: string;
  filename?: string;
  asset_type?: string;
  mime_type?: string;
  size_bytes?: number;
  width?: number;
  height?: number;
  alt_text?: string;
  visibility?: string;
  /** Preview URL (constructed from asset ID) */
  url?: string;
  /** Preview type (alias for asset_type, used by media-preview-modal) */
  type?: string;
  /** Caption for preview modal */
  caption?: string;
}

/** Resolved system-prompt preview returned by the prompt-template endpoint. */
export interface PromptTemplateInfo {
  purpose: string;
  prompt: string;
  source: string;
  characterName: string | null;
  registryDefault: string;
  /** Per-chat prompt override (null = use default resolution). */
  override: string | null;
  /** True when an override is currently active for this chat. */
  usingOverride: boolean;
  /** Bound LLM prompt template id (null = default resolution). */
  promptTemplateId: string | null;
  /** Per-chat Author's Note override (null = use the actor default). */
  authorNoteOverride: string | null;
  /** Actor fallback for the Author's Note (post-history instructions). */
  authorNoteDefault: string | null;
  /** Effective note: the chat override when set, else the actor default. */
  authorNote: string | null;
}

/** A quick-reply button: label + slash command, optional trigger event. */
export interface QuickReplyButton {
  label: string;
  command: string;
  trigger?: "startup" | "user" | "ai";
}

/** */
export interface PreviewAsset {
  id: string;
  filename?: string;
  mime_type?: string;
  size_bytes?: number;
  asset_type?: string;
  avatar_asset_id?: string;
}

/** */
export interface WorldDetailInit {
  worldId: string;
  locations: { id: string; name: string; description: string | null; world_id: string }[];
}
export type {
  NotificationBellState,
  NotificationCenterItem,
  NotificationCenterState,
  NotificationListItem,
  NotificationPrefsState,
} from "./types-notifications";
export type {
  OmniAssetHit,
  OmniCharacterHit,
  OmniChatHit,
  OmniHelpField,
  OmniMessageHit,
  OmniNoticeGroup,
  OmniSearchNotice,
  OmniSearchResults,
  OmniSearchState,
  OmniSearchSurface,
  OmniSuggestItem,
} from "./types-omni-search";
export type {
  RagChunkHit,
  RagDocumentSummary,
  RagHistoryItem,
  RagPanelState,
} from "./types-rag";
