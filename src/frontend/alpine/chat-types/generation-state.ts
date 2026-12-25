// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { GenerationDetail, } from "./messages";

/**
 * Live-generation transport and response-variant state: the SSE stream, its
 * tool-call buffer, and the swipe/variant picker.
 */

/** A parked ask_user question surfaced in the composer banner. */
export interface ChatPendingMessage {
  askId: string;
  question: string;
  createdAt: string;
}

export interface ChatCoreGenerationState {
  _generationEventSource: EventSource | null;
  /** Rendered tool-call blocks emitted during live streaming (prepended to stream container). */
  _streamToolCalls: string[];
  /** Latest streamed content HTML (preserved so tool-call renders don't wipe it). */
  _streamContent: string;
  /** Latest harness job-status line pushed over the per-chat SSE stream (empty = none). */
  _jobStatusLine: string;
  /** Latest `generation.progress` line (percent/stage) from the SSE stream (empty = none). */
  _generationProgressLine: string;
  /** Intermediate preview URL from a `generation.progress` event (null = none). */
  _generationProgressPreview: string | null;
  /** Pending-message banner state for the active chat (null when answered/removed). */
  pendingMessage: ChatPendingMessage | null;
  /** Answer draft for the parked question. */
  pendingMessageAnswer: string;
  generationDetail: GenerationDetail | null;
  connectGenerationSSE(chatId: string,): void;
  loadPendingMessage(chatId: string,): Promise<void>;
  applyPendingMessageState(raw: string,): void;
  answerPendingMessage(): Promise<void>;
  editPendingMessage(): void;
  removePendingMessage(): Promise<void>;
  sendWithPreferredMode(chatId: string, onDone?: () => void,): Promise<void>;
  renderStreamContainer(): void;
  _cleanupSSE(): void;
  cancelGeneration(): Promise<void>;
  regenerateResponse(): Promise<void>;
  regenerateVariant(messageId: string, style?: string | null,): Promise<void>;
  switchVariant(messageId: string, direction: number,): Promise<void>;
  _variantsOpen: boolean;
  _variantsLoading: boolean;
  _variantsFor: string | null;
  _variants: { id: string; content: string }[];
  openVariants(messageId: string,): Promise<void>;
  closeVariants(): void;
  selectVariantByIndex(messageId: string, index: number,): Promise<void>;
  continueMessage(messageId: string,): Promise<void>;
  retryFromPoint(attemptId: string, step: number,): Promise<void>;
}
