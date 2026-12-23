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

/** */
export interface NotificationListItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: number;
}

/** */
export interface NotificationBellState {
  open: boolean;
  unreadCount: number;
  items: NotificationListItem[];
  init: () => void;
  refresh: () => Promise<void>;
  connect: () => void;
  toggle: () => void;
  iconFor: (type: string,) => string;
  markRead: (id: string,) => Promise<void>;
  markAllRead: () => Promise<void>;
  dismiss: (id: string,) => Promise<void>;
  goTo: (link: string | null,) => void;
}

/** */
export interface NotificationPrefsState {
  loaded: boolean;
  saving: boolean;
  enabled: Record<string, boolean>;
  mutedWorlds: string[];
  types: { key: string; label: string }[];
  init: () => void;
  refresh: () => Promise<void>;
  toggleType: (key: string,) => Promise<void>;
  toggleMuteWorld: (worldId: string,) => Promise<void>;
  save: () => Promise<void>;
}

/** A single notification row rendered by the notification center. */
export interface NotificationCenterItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: number;
  createdAt?: string;
}

/** Standalone notification center page component (`/views/notifications`). */
export interface NotificationCenterState {
  loaded: boolean;
  saving: boolean;
  items: NotificationCenterItem[];
  filter: "all" | "unread";
  showFilters: boolean;
  prefs: Record<string, boolean>;
  types: { key: string; label: string }[];
  init: () => void;
  refresh: () => Promise<void>;
  visible: () => NotificationCenterItem[];
  unreadCount: () => number;
  onOpen: (item: NotificationCenterItem,) => Promise<void>;
  markRead: (id: string,) => Promise<void>;
  markAllRead: () => Promise<void>;
  loadPrefs: () => Promise<void>;
  toggleType: (key: string,) => Promise<void>;
  savePrefs: () => Promise<void>;
  iconFor: (type: string,) => string;
  timeAgo: (iso: string | undefined,) => string;
}

/** One chat hit from the unified `/api/search` route. */
export interface OmniChatHit {
  chatId: string;
  chatName: string;
}

/** One message hit from the unified `/api/search` route. */
export interface OmniMessageHit {
  messageId: string;
  chatId: string;
  snippet: string;
}

/** One asset hit from the unified `/api/search` route. */
export interface OmniAssetHit {
  assetId: string;
  filename: string;
  matchScore: number;
}

/** One character (actor) hit from the unified `/api/search` route. */
export interface OmniCharacterHit {
  characterId: string;
  name: string;
  avatarAssetId: string | null;
}

/** Grouped response payload of the unified `/api/search` route. */
export interface OmniSearchResults {
  chats: OmniChatHit[];
  messages: OmniMessageHit[];
  assets: OmniAssetHit[];
  characters: OmniCharacterHit[];
}

/** Search-page surface filter (`?in=`); distinct from federation `?scope=`. */
export type OmniSearchSurface = "everywhere" | "chats" | "messages" | "assets" | "characters";

/**
 * Additive DSL notice returned by the unified search route in DSL mode.
 * `code` and `surface` are widened to `string`: future backend codes/surfaces
 * must never break the frontend build or render (unknown codes render raw).
 */
export interface OmniSearchNotice {
  code: string;
  field?: string;
  surface?: string;
}

/** One surface-grouped section of the backend notices strip (U4b). */
export interface OmniNoticeGroup {
  /** Notified surface, or "" for the general (no-surface) section. */
  surface: string;
  /** Localized surface label (or raw surface / localized "General"). */
  label: string;
  /** Localized notice lines in arrival order. */
  notices: string[];
}

/** One static-vocabulary item in the omni-search suggestion popover. */
export interface OmniSuggestItem {
  kind: "field" | "value";
  field: string;
  value?: string;
  label: string;
  insertText: string;
}

/** One registry-generated field row in the omni-search DSL help block. */
export interface OmniHelpField {
  name: string;
  kind: string;
  detail: string;
}

/** Omni-search page component (`/views/search`, unified cross-surface search). */
export interface OmniSearchState {
  q: string;
  /** Active `?in=` surface filter (default `everywhere`). */
  surface: OmniSearchSurface;
  /** Validated `?chatId=` forwarded to the search route ("" when absent/invalid). */
  chatId: string;
  loading: boolean;
  error: boolean;
  /** Query the current `results` belong to ("" until a search succeeded). */
  queried: string;
  results: OmniSearchResults;
  notices: OmniSearchNotice[];
  /** Invalid `?in=` fell back to `everywhere`. */
  invalidIn: boolean;
  /** Invalid `?chatId=` was ignored. */
  invalidChatId: boolean;
  /** Static-vocabulary suggestions for the caret token. */
  suggestions: OmniSuggestItem[];
  /** Popover visibility (hidden on empty query / no matches). */
  suggestOpen: boolean;
  /** Highlighted suggestion index. */
  suggestIndex: number;
  /** Polite live-region text for the last completed run ("" before first run). */
  announcement: string;
  /** Registry-derived DSL help fields (generated from DSL_FIELDS). */
  helpFields: OmniHelpField[];
  /** Example DSL queries shown in the help block. */
  helpExamples: string[];
  updateSuggestions: (event: Event,) => void;
  announce: (text: string,) => void;
  acceptSuggestionAt: (index: number,) => boolean;
  suggestActiveId: () => string | null;
  handleSuggestKeydown: (event: KeyboardEvent,) => void;
  readUrl: () => void;
  writeUrl: () => void;
  init: () => Promise<void>;
  destroy: () => void;
  noticesText: () => string;
  localNoticesText: () => string;
  malformedText: () => string;
  noticeGroups: () => OmniNoticeGroup[];
  selectSurface: (surface: OmniSearchSurface,) => Promise<void>;
  submit: () => Promise<void>;
  total: () => number;
  noResultsLabel: () => string;
  surfaceLabel: () => string;
  isActiveCategoryEmpty: () => boolean;
  isDegradedEmpty: () => boolean;
  showEmptyState: () => boolean;
  activeEmptyLabel: () => string;
  run: () => Promise<void>;
  openChat: (chatId: string,) => void;
  openAsset: (assetId: string,) => void;
  openCharacter: (characterId: string,) => void;
}

/** Metadata-only document row from GET /rag/documents (never chunk text). */
export interface RagDocumentSummary {
  id: string;
  sourceKind: string;
  sourceId: string;
  sourceUri: string | null;
  title?: string;
  mimeType: string;
  byteSize: number;
  worldId: string | null;
  chatId: string | null;
  status: string;
  chunkCount: number;
  tokenCount: number;
  updatedAt: string;
}

/** One retrieved chunk hit from POST /rag/query. */
export interface RagChunkHit {
  chunkId: string;
  documentId: string;
  sourceKind: string;
  sourceId: string;
  title?: string;
  sourceUri?: string;
  content: string;
  score: number;
  chunkIndex: number;
}

/** One metadata-only history row from GET /rag/history (never query text). */
export interface RagHistoryItem {
  timestamp: string;
  surface: string;
  hitCount: number;
}

/** RAG knowledge panel component (`/views/rag`, F6 minimal panel). */
export interface RagPanelState {
  worldId: string;
  documents: RagDocumentSummary[];
  page: number;
  totalPages: number;
  docsLoading: boolean;
  docsError: boolean;
  docsLoaded: boolean;
  q: string;
  queryLoading: boolean;
  queryError: boolean;
  /** Query the current `chunks` belong to ("" until a search succeeded). */
  queried: string;
  chunks: RagChunkHit[];
  history: RagHistoryItem[];
  historyLoaded: boolean;
  uploadTitle: string;
  uploadText: string;
  uploading: boolean;
  uploadError: boolean;
  uploadDone: boolean;
  init: () => Promise<void>;
  loadDocuments: (page?: number,) => Promise<void>;
  canPrevPage: () => boolean;
  canNextPage: () => boolean;
  pageLabel: () => string;
  runQuery: () => Promise<void>;
  noResultsLabel: () => string;
  loadHistory: () => Promise<void>;
  upload: () => Promise<void>;
}
