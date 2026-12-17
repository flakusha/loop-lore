// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat Service Layer barrel.
 *
 * Re-exports the public surface of all chat service modules. Routes,
 * generation, and the chat module index import from `../chat/service`;
 * this barrel keeps that import path stable.
 */

// ── Access ────────────────────────────────────────────────────
export { checkChatAccess, checkChatSettingsAccess, } from "./access";

// ── Chat CRUD ─────────────────────────────────────────────────
export {
  archiveChat,
  batchArchiveChats,
  batchDeleteChats,
  batchExportChats,
  createChat,
  deleteChat,
  getChat,
  isChatArchived,
  unarchiveChat,
  updateChat,
} from "./chats";
export { updateGmGuidance, } from "./crud";

// ── Chat setup templates ──────────────────────────────────────
export {
  CHAT_SETUP_TEMPLATE_DEFAULTS,
  createChatSetupTemplate,
  deleteChatSetupTemplate,
  getChatSetupTemplate,
  listChatSetupTemplates,
  seedChatSetupTemplates,
  updateChatSetupTemplate,
} from "./templates";

// ── Transitions ───────────────────────────────────────────────
export { migrateChat, } from "./transitions";

// ── Turn order (C1 — group-chat turn-order indicator) ────────
export { resolveGroupTurnOrder, } from "./turn-order";
export type { GroupTurnOrder, TurnOrderSlot, } from "./turn-order";

// ── Participants ──────────────────────────────────────────────
export {
  type AssistantImpersonationInput,
  type AssistantImpersonator,
  isAssistantParticipant,
  updateAssistantImpersonation,
  updateImpersonation,
} from "./participants";

// ── Ownership transfer (TASK-chat-feature-ownership-transfer) ─
export {
  transferOwnership,
  type TransferOwnershipOptions,
  type TransferOwnershipOutcome,
  type TransferOwnershipResult,
} from "./ownership";

// ── Owners set (epic-chat-multi-ownership) ──────────────────────
export { addChatOwner, removeChatOwner, } from "./owners";
export { isChatManager, isChatOwner, listOwnerUserIds, } from "./owners-core";
export {
  type AddChatOwnerOptions,
  type ChatOwnersOpOutcome,
  type ChatOwnersOpResult,
  MAX_CHAT_OWNERS,
  type RemoveChatOwnerOptions,
} from "./owners-types";

// ── Party join/leave (C7 — group-chat VN party) ──────────────
export {
  joinParty,
  leaveParty,
  type PartyJoinParams,
  type PartyJoinResult,
  type PartyLeaveParams,
  type PartyLeaveResult,
} from "./party";

// ── Convert solo chat to group ────────────────────────────────
export { convertChatToGroup, type ConvertChatToGroupResult, } from "./convert";

// ── Party split / reunion (C7 Phase 3) ─────────────────────────
export {
  detectReuniteIntent,
  detectSplitIntent,
  reuniteChats,
  type ReunitePartyParams,
  type ReunitePartyResult,
  type SplitBranch,
  splitParty,
  type SplitPartyParams,
  type SplitPartyResult,
} from "./split";

// ── Branching (FEAT-045 — conversation branches) ────────────────
export {
  type ChatBranchRecord,
  type ChatBranchWithMeta,
  forkBranch,
  type ForkBranchParams,
  type ForkBranchResult,
  getMessagesForBranch,
  listBranches,
  type ListBranchesResult,
  switchActiveBranch,
  type SwitchActiveBranchParams,
  type SwitchActiveBranchResult,
} from "./branches";

// ── Branch navigation (FEAT-046) ─────────────────────────────────
export {
  deleteBranch,
  type DeleteBranchResult,
  getBranch,
  type GetBranchResult,
  renameBranch,
  type RenameBranchResult,
} from "./branch-crud";
export {
  type BranchCursor,
  encodeBranchCursor,
  listBranchesPage,
  type ListBranchesPageResult,
} from "./branch-list";
export { mergeBranch, type MergeBranchResult, } from "./branch-merge";

// ── Content merge (FEA-2026-047) ──────────────────────────────
export {
  applyHunks,
  baseOrdinal,
  buildMergePromptMessages,
  buildPreview,
  type BuildPreviewOptions,
  type BuildPreviewResult,
  type ChangeBlock,
  changeBlocks,
  changedLineRatio,
  confirmMerge,
  type ConfirmMergeOptions,
  type ConfirmMergeResult,
  continueFromMerge,
  type ContinueFromMergeOptions,
  type ContinueFromMergeResult,
  diffLines,
  type DiffOp,
  finalizeMergeRow,
  guardDraftToConfirmed,
  initiateMerge,
  type InitiateMergeOptions,
  type InitiateMergeResult,
  insertMergeRow,
  insertResultRows,
  insertSourceRows,
  isMergeMode,
  listSources,
  loadMerge,
  loadMergeByIdempotencyKey,
  lowestCommonAncestor,
  MAX_MERGE_NODES,
  MERGE_MODES,
  MERGE_SYSTEM_PROMPT_FALLBACK,
  type MergeConflictChoice,
  type MergeDraftMessage,
  type MergeError,
  type MergeGraph,
  type MergeHunk,
  type MergeMetadata,
  MergeMode,
  type MergePreviewRequest,
  type MergeRecord,
  type MergeSource,
  type MergeSourceRow,
  type MergeSourceTip,
  type MergeStatus,
  MergeTxAbort,
  modeInstruction,
  overlayOrdinal,
  parseMergeDraft,
  planMergeBudget,
  previewRequestFor,
  resolveMergeGraph,
  resolveMergeSystemPrompt,
  threeWayOverlay,
  truncateLines,
  updateMergeMetadata,
} from "./merge";

// ── Messages ──────────────────────────────────────────────────
export {
  getMessageVariants,
  getMessageWithAccess,
  listMessages,
} from "./read";
export { regenerateMessageVariant, regenIdempotencyKey, } from "./write";

// ── Message visibility ────────────────────────────────────────
export { hardDeleteChat, updateMessageVisibility, } from "./visibility";

export {
  applyRewriteToMessage,
  type RewriteApplyError,
  type RewriteApplyOptions,
} from "./rewrite-apply";

// ── Message seen-state (VN mode / AI processing) ─────────────
export {
  deleteMessageSeen,
  getMessageSeen,
  recordMessageSeen,
  type SeenStateRecord,
} from "./seen";

// ── Location events ───────────────────────────────────────────
export { getLocationHistory, recordLocationChange, } from "./location-events";

// ── Message polls (TASK-message-polls-votes) ─────────────────
export {
  closePoll,
  type ClosePollResult,
  createPoll,
  type CreatePollResult,
  getMessagePoll,
  type GetPollResult,
  listChatPolls,
  type ListPollsResult,
  type MessagePoll,
  type PollParams,
  type PollResult,
  type PollTally,
  votePoll,
  type VotePollResult,
} from "./polls";

// ── Link previews (TASK-link-previews-unfurl) ────────────────
export {
  type LinkPreview,
  unfurlLinkPreview,
  type UnfurlResult,
} from "./link-previews";

// ── Shared schema + error/result types ────────────────────────
export type {
  ChatSetupTemplate,
  CreateChatParams,
  KeyMechanicConflictError,
  ListMessagesParams,
  MigrateChatParams,
  MigrateChatResult,
  RegenerateVariantParams,
  RegenerateVariantResult,
  ServiceError,
  TemplateMutationResult,
  UpdateChatParams,
  UpdateChatResult,
} from "./types";
