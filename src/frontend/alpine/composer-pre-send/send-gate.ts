// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { TurnStrategy, } from "../../../db/enums-core/users";

/** Reason text surfaced in the UI when the gate blocks send. */
export type SendBlockedReason =
  | "no_active_chat"
  | "chat_paused"
  | "pending_choice"
  | "not_your_turn"
  | "no_actor_selected";

/** Validation outcome for a pre-send draft. */
export interface PreSendValidation {
  ok: boolean;
  mentionedActorIds: string[];
  unresolvedMentions: string[];
  isPassToken: boolean;
  isInitiativeClaim: boolean;
  unknownAssetRefs: string[];
}

/**
 * Gate reasons the turn-skip control can resolve. `no_active_chat` is
 * excluded: a skip needs an active chat, so there is nothing to escape into.
 */
export const HARD_GATE_REASONS: Partial<Record<SendBlockedReason, true>> = {
  chat_paused: true,
  pending_choice: true,
  not_your_turn: true,
  no_actor_selected: true,
};

/**
 * Inputs for the send gate. All fields are read off the existing ChatState
 * reactive surface — no async lookups.
 *
 * ponytail: ceiling — these fields are NOT yet populated on `ChatState`.
 * Wiring `turnOrder` / `turnStrategy` / `userActorId` / `currentActorIdForTurn` /
 * `isPaused` into the reactive `ChatState` aggregate is a follow-up scope change.
 */
export interface SendGateInputs {
  activeChat: string | null;
  /** Advisory VN-card flag; authoritative check is the server-side 409. */
  pendingDecision?: boolean;
  isPaused: boolean;
  currentActorId: string | null;
  /**
   * Active impersonation target. When set, the gate treats the impersonated
   * actor as the speaker (the user is "playing as" them).
   */
  impersonatingActorId: string | null;
  /**
   * Turn strategy for the active chat. `null` ⇒ no gate (direct chats and
   * freeform roleplay).
   */
  turnStrategy: string | null;
  /**
   * Ordered list of actor ids eligible to speak under turn rules. Empty when
   * the strategy is not turn-based OR when the order has not been computed
   * yet (the chat is brand new).
   */
  turnOrder: string[];
  /**
   * Current speaker id. For round_robin / scene_based this is the actor
   * whose turn it currently is.
   */
  currentActorIdForTurn: string | null;
  /**
   * The actor id the message will be attributed to. For a human send this
   * is normally the user's own actor id, but it can be redirected via
   * impersonation (`impersonatingActorId`).
   */
  userActorId: string | null;
}

/**
 * Decide whether send is blocked under client-known state. Returns `null`
 * when send is allowed, or a `SendBlockedReason` describing why.
 * @param inputs
 * @returns {SendBlockedReason | null}
 */
export function computeSendBlocked(inputs: SendGateInputs,): SendBlockedReason | null {
  if (!inputs.activeChat) { return "no_active_chat"; }
  if (inputs.pendingDecision) { return "pending_choice"; }
  if (inputs.isPaused) { return "chat_paused"; }
  const resolvedActorId = inputs.impersonatingActorId ?? inputs.userActorId;
  if (!resolvedActorId) { return "no_actor_selected"; }
  const blockingStrategies = new Set<string>([TurnStrategy.RoundRobin, TurnStrategy.SceneBased,],);
  if (!inputs.turnStrategy || !blockingStrategies.has(inputs.turnStrategy,)) { return null; }
  if (inputs.turnOrder.length === 0) { return null; }
  const isCurrent = inputs.currentActorIdForTurn === resolvedActorId;
  // An impersonated character is excluded from the AI-eligible turnOrder, so
  // a human driving the current speaker does not need order membership.
  const impersonatingCurrent = inputs.impersonatingActorId === resolvedActorId && isCurrent;
  const inOrder = inputs.turnOrder.includes(resolvedActorId,) || impersonatingCurrent;
  if (!inOrder || !isCurrent) { return "not_your_turn"; }
  return null;
}

/**
 * Translate a `SendBlockedReason` into human-readable text for a tooltip /
 * aria-label. Caller picks the locale catalogue key — this function returns
 * a stable English fallback.
 * @param reason
 * @returns {string}
 */
export function sendBlockedReasonText(reason: SendBlockedReason,): string {
  switch (reason) {
    case "no_active_chat": {
      return "Open a chat before sending.";
    }

    case "pending_choice": {
      return "Resolve the pending choice before sending — skip it from the card.";
    }

    case "chat_paused": {
      return "Chat is paused.";
    }

    case "no_actor_selected": {
      return "Pick a character to send as.";
    }

    case "not_your_turn": {
      return "It's not your turn — wait for the current speaker.";
    }
  }
}

/** Reactive shape of the composer pre-send helpers when merged into ChatState. */
export interface ComposerPreSendState {
  _draftStorageKey: string;
  _draftTtlMs: number;
  _sendBlockedReason: SendBlockedReason | null;
  _sendBlockedHint: string;
  /** True while a hard gate blocks send — the skip control lights up. */
  _turnSkipSuggested: boolean;
  /** Reactive verdict derived from the current ChatState — drives the button. */
  get sendBlockedReason(): SendBlockedReason | null;
  /** Visible text for the disabled send button / skip hint. */
  get sendGateHint(): string;
  /** True when the blocked reason has a skip escape hatch. */
  get turnSkipSuggested(): boolean;
  restoreDraft(chatId: string,): string | null;
  persistDraft(chatId: string, text: string,): void;
  isSendBlocked(inputs: SendGateInputs,): SendBlockedReason | null;
  /**
   * Read-only wrapper for the validator - exposed so the template can call
   * it inline (x-on:input="validateDraft($event.target.value)").
   */
  validateDraft(
    text: string,
    participants: { actorId: string; displayName: string }[],
    pendingAssetIds: string[],
  ): PreSendValidation;
  /** Composer preview toggle (default off — no behavior change). */
  _showComposerPreview: boolean;
  /** Stream-responses preference (default on, persisted per chat). */
  _streamResponses: boolean;
  toggleComposerPreview(): void;
  /** Sanitized preview HTML for the current `$refs.messageInput` value. */
  composerPreviewHtml(): string;
  /** Ctrl+Shift+P chord handler for the preview toggle. */
  handlePreviewKeydown(event: KeyboardEvent,): void;
  getStreamPreference(chatId: string,): boolean;
  setStreamPreference(chatId: string, value: boolean,): void;
  toggleStreamResponses(): void;
}

/** Inputs the factory needs from the surrounding Alpine context. */
export interface ComposerPreSendDeps {
  storage?: Storage | null;
  /** Now-provider for tests; defaults to `Date.now`. */
  now?: () => number;
}
