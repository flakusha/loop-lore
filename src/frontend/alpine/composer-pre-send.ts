// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 280

/**
 * Composer pre-send helpers - facade that re-exports the factory, type
 * surface, and pure helpers from `composer-pre-send/`. The submodules keep
 * each concern under the AGENTS.md <200L ceiling:
 *
 *   - `constants.ts`        - TTL + storage keys (drafts + stream pref)
 *   - `send-gate.ts`        - types + `computeSendBlocked` + reason text
 *   - `draft-codec.ts`      - `StoredDraft` + `decodeStoredDraft`
 *   - `validate.ts`         - `validatePreSend`
 *   - `preview.ts`          - preview sanitize + stream-pref storage helpers
 *   - `composer-pre-send.ts` (this file) - factory + reactive state shape
 *
 * Ticket: TASK-chat-feature-entry-field-pre-send.
 */

import { stripLeadingMention, } from "../../group-chat/mention-parser";
import { isVnDecisionPending, } from "../vn/pending-decision";
import { mergeReactiveSource, } from "./chat/merge-reactive";
import { DRAFT_STORAGE_KEY, DRAFT_TTL_MS, STREAM_PREF_KEY, } from "./composer-pre-send/constants";
import { decodeStoredDraft, type StoredDraft, } from "./composer-pre-send/draft-codec";
import {
  isPreviewToggleEvent,
  readStreamPreference,
  renderPreviewHtml,
  writeStreamPreference,
} from "./composer-pre-send/preview";
import {
  type ComposerPreSendDeps,
  type ComposerPreSendState,
  computeSendBlocked,
  HARD_GATE_REASONS,
  type PreSendValidation,
  type SendBlockedReason,
  sendBlockedReasonText,
  type SendGateInputs,
} from "./composer-pre-send/send-gate";
import { validatePreSend, } from "./composer-pre-send/validate";
import { safeJsonParse, safeJsonStringify, } from "./json";

export { DRAFT_STORAGE_KEY, DRAFT_TTL_MS, STREAM_PREF_KEY, };
export type {
  ComposerPreSendDeps,
  ComposerPreSendState,
  PreSendValidation,
  SendBlockedReason,
  SendGateInputs,
  StoredDraft,
};
export { computeSendBlocked, decodeStoredDraft, sendBlockedReasonText, validatePreSend, };

/** Minimal ChatState fields the reactive composer gate reads. */
interface SendGateHost extends ComposerPreSendState {
  activeChat: string | null;
  currentChat?: { story_state?: string | null } | null;
  isChatPaused?: (chat: unknown,) => boolean;
  _groupPaused?: boolean;
  impersonatingActorId?: string | null;
  _participants?: { actor_id: string; actor_type: string }[];
  _turnOrder?: {
    strategy: string | null;
    currentActorId: string | null;
    order: { actor_id: string }[];
  } | null;
}

/**
 * Factory: build the composer pre-send state object. Pulled out of
 * `bootstrap.ts` so the surface can be exercised without an Alpine
 * component instance.
 * @param deps
 * @returns {ComposerPreSendState}
 */
export function createComposerPreSend(deps: ComposerPreSendDeps = {},): ComposerPreSendState {
  const storage = deps.storage ??
    (typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis as { localStorage?: Storage }).localStorage ?? null
      : null);

  const now = deps.now ?? Date.now;

  return {
    _draftStorageKey: DRAFT_STORAGE_KEY,
    _draftTtlMs: DRAFT_TTL_MS,
    _sendBlockedReason: null,
    _sendBlockedHint: "",
    _turnSkipSuggested: false,
    get sendBlockedReason(): SendBlockedReason | null {
      const ctx = this as unknown as SendGateHost;
      const userActorId = ctx._participants?.find((p,) => p.actor_type === "user")?.actor_id ?? null;
      const paused = ctx.isChatPaused
        ? ctx.isChatPaused(ctx.currentChat ?? null,)
        : (ctx._groupPaused ?? false);

      return computeSendBlocked({
        activeChat: ctx.activeChat,
        pendingDecision: isVnDecisionPending(),
        isPaused: paused,
        currentActorId: userActorId,
        impersonatingActorId: ctx.impersonatingActorId ?? null,
        turnStrategy: ctx._turnOrder?.strategy ?? null,
        turnOrder: (ctx._turnOrder?.order ?? []).map((slot,) => slot.actor_id),
        currentActorIdForTurn: ctx._turnOrder?.currentActorId ?? null,
        userActorId,
      },);
    },
    get sendGateHint(): string {
      const reason = (this as unknown as ComposerPreSendState).sendBlockedReason;
      return reason === null ? "" : sendBlockedReasonText(reason,);
    },
    get turnSkipSuggested(): boolean {
      const reason = (this as unknown as ComposerPreSendState).sendBlockedReason;
      return reason !== null && HARD_GATE_REASONS[reason] === true;
    },
    _showComposerPreview: false,
    _streamResponses: readStreamPreference(storage, null,),
    /**
     * @param {string} chatId
     * @returns {string | null}
     */
    restoreDraft(chatId: string,): string | null {
      if (!storage || !chatId) { return null; }
      const raw = storage.getItem(DRAFT_STORAGE_KEY,);
      if (!raw) { return null; }
      try {
        const mapResult = safeJsonParse<Record<string, unknown>>(raw,);
        if (!mapResult.ok) { return null; }
        const map = mapResult.value;
        const entry = map[chatId];
        if (!entry) { return null; }
        const entryJson = safeJsonStringify(entry,);
        const decoded = entryJson.ok ? decodeStoredDraft(entryJson.value, now,) : null;
        if (!decoded || decoded.chatId !== chatId) {
          // Evict malformed / mismatched / expired entries so a stale key does
          // not linger across reloads.
          delete map[chatId];
          const cleanupJson = safeJsonStringify(map,);
          if (cleanupJson.ok) { storage.setItem(DRAFT_STORAGE_KEY, cleanupJson.value,); }
          return null;
        }

        return decoded.text;
      } catch {
        return null;
      }
    },
    /**
     * @param {string} chatId
     * @param {string} text
     * @returns {void}
     */
    persistDraft(chatId: string, text: string,): void {
      if (!storage || !chatId) { return; }
      let map: Record<string, unknown> = {};
      const raw = storage.getItem(DRAFT_STORAGE_KEY,);
      if (raw) {
        const loadResult = safeJsonParse<Record<string, unknown>>(raw,);
        if (loadResult.ok) { map = loadResult.value; }
      }

      if (text.trim().length === 0) {
        delete map[chatId];
      } else {
        map[chatId] = { chatId, text, savedAt: now(), } satisfies StoredDraft;
      }

      const persistJson = safeJsonStringify(map,);
      if (persistJson.ok) { storage.setItem(DRAFT_STORAGE_KEY, persistJson.value,); }
    },
    /**
     * @param {SendGateInputs} inputs
     * @returns {SendBlockedReason | null}
     */
    isSendBlocked(inputs: SendGateInputs,): SendBlockedReason | null {
      const reason = computeSendBlocked(inputs,);
      (this as ComposerPreSendState)._sendBlockedReason = reason;
      (this as ComposerPreSendState)._sendBlockedHint = reason === null ? "" : sendBlockedReasonText(reason,);
      // Escape-hatch affordance: hard gates point the composer at the
      // skip control (epic-actor-turn-skip AC).
      (this as ComposerPreSendState)._turnSkipSuggested = reason !== null && HARD_GATE_REASONS[reason] === true;
      return reason;
    },
    /**
     * @param {unknown} text
     * @param {unknown} participants
     * @param {unknown} pendingAssetIds
     * @returns {PreSendValidation}
     */
    validateDraft(text, participants, pendingAssetIds,) {
      return validatePreSend(text, participants, pendingAssetIds,);
    },
    /**
     * @returns {void}
     */
    toggleComposerPreview(): void {
      const self = this as ComposerPreSendState;
      self._showComposerPreview = !self._showComposerPreview;
    },
    /**
     * @returns {string}
     */
    composerPreviewHtml(): string {
      const refs = (this as ComposerPreSendState & { $refs?: Record<string, unknown> }).$refs;
      const input = refs?.["messageInput"] as { value?: unknown } | undefined;
      const raw = typeof input?.value === "string" ? input.value : "";
      return renderPreviewHtml(raw,);
    },
    /**
     * @param {KeyboardEvent} event
     * @returns {void}
     */
    handlePreviewKeydown(event: KeyboardEvent,): void {
      if (!isPreviewToggleEvent(event,)) { return; }
      event.preventDefault();
      (this as ComposerPreSendState).toggleComposerPreview();
    },
    /**
     * @param {string} chatId
     * @returns {boolean}
     */
    getStreamPreference(chatId: string,): boolean {
      return readStreamPreference(storage, chatId,);
    },
    /**
     * @param {string} chatId
     * @param {boolean} value
     * @returns {void}
     */
    setStreamPreference(chatId: string, value: boolean,): void {
      (this as ComposerPreSendState)._streamResponses = value;
      writeStreamPreference(storage, chatId, value,);
    },
    /**
     * @returns {void}
     */
    toggleStreamResponses(): void {
      const self = this as ComposerPreSendState & { activeChat?: string | null };
      const next = !self._streamResponses;
      self._streamResponses = next;
      writeStreamPreference(storage, self.activeChat ?? null, next,);
    },
  };
}

/**
 * Compose the `validateDraft` shim. Kept as a separate export so the factory
 * stays minimal while the template-friendly surface (with the validator
 * wired in) is one symbol the bootstrap imports.
 * @param factory
 * @returns {ComposerPreSendState}
 */
export function attachValidateDraft(factory: ComposerPreSendState,): ComposerPreSendState {
  // Descriptor-preserving merge: the factory declares `sendBlockedReason`,
  // `sendGateHint` and `turnSkipSuggested` as getters — a plain spread
  // evaluates them once and freezes a stale snapshot before bootstrap.
  // The factory type has no index signature; the merge writes through the
  // property descriptor surface, so the accumulator is keyed generically and
  // narrowed back to the factory type for the caller.
  const composed: Record<string, unknown> = {};
  mergeReactiveSource(composed, factory,);

  /**
   * @param {unknown} text
   * @param {unknown} participants
   * @param {unknown} pendingAssetIds
   * @returns {PreSendValidation}
   */
  const validateDraft = (
    text: Parameters<typeof validatePreSend>[0],
    participants: Parameters<typeof validatePreSend>[1],
    pendingAssetIds: Parameters<typeof validatePreSend>[2],
  ) => validatePreSend(text, participants, pendingAssetIds,);

  composed.validateDraft = validateDraft;
  return composed as unknown as ComposerPreSendState;
}

/** Re-exported so the test surface has a single entry point. */
export { stripLeadingMention, };
