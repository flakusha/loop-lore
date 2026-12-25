// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { DictationSession, } from "../chat-dictation";
import type { MessagePoll, } from "./messages";

/** Chat-page UI overlay, dialog, and reaction state. */
export interface ChatCoreUiState {
  _hamburgerOpen: Record<string, boolean>;
  _statsOpen: Record<string, boolean>;
  _contextMenu: { visible: boolean; messageId: string | null; x: number; y: number };
  _flagDialog: {
    open: boolean;
    contentType: "message" | "asset";
    contentId: string | null;
    chatId: string | null;
  };
  _flagReason: string;
  _flagOther: string;
  _flagBusy: boolean;
  openFlagDialog(contentType: "message" | "asset", contentId: string, chatId: string | null,): void;
  closeFlagDialog(): void;
  submitFlag(): Promise<void>;
  _impersonationLoaded: boolean;
  _storageHandler: ((e: StorageEvent,) => void) | null;
  _unseenCounts: Record<string, number>;
  _isScrolledUp: boolean;
  _scrollEl: Element | null;
  _scrollHandler: (() => void) | null;
  _debugView: boolean;
  _showCommandPalette: boolean;
  _activeCommand: string;
  _commandList: { name: string; descriptionKey: string; description: string; requiredRole?: string }[];
  _filteredCommands: { name: string; descriptionKey: string; description: string; requiredRole?: string }[];
  _paletteActiveIndex: number;
  _hiddenCommandCount: number;
  _viewerRole(): string;
  _visibleCommands(): { name: string; descriptionKey: string; description: string; requiredRole?: string }[];
  _applyPaletteFilter(role: string,): void;
  _loadCommandList(): Promise<void>;
  acceptPaletteAtIndex(index: number,): void;
  movePaletteSelection(delta: 1 | -1,): void;
  openContextMenu(event: MouseEvent, msgId: string,): void;
  closeContextMenu(): void;
  toggleReaction(msgId: string, emoji: string,): Promise<void>;
  loadMessageReactions(msgId: string,): Promise<void>;
  loadAllReactions(): Promise<void>;
  loadChatPolls(): Promise<void>;
  openPollComposer(msgId: string,): void;
  closePollComposer(): void;
  createMessagePoll(): Promise<void>;
  votePollOption(msgId: string, optionIdx: number,): Promise<void>;
  closeMessagePoll(msgId: string,): Promise<void>;
  applyPoll(poll: MessagePoll,): void;
  _pollComposer: { messageId: string; question: string; optionsText: string; multi: boolean } | null;
  _voiceRecording: boolean;
  _voiceRecorder: MediaRecorder | null;
  _voiceChunks: Blob[];
  _dictating: boolean;
  _dictationSupported: boolean;
  _dictationSession: DictationSession | null;
  _dictationBase: string;
  toggleDictation(): void;
  startVoiceRecording(): Promise<void>;
  stopVoiceRecordingAndSend(): Promise<void>;
  loadQuickEmojis(): Promise<void>;
  _reactionPicker: { visible: boolean; messageId: string; x: number; y: number };
  _reactionActiveIndex: number;
  _quickEmojis: string[];
  showReactionPicker(msgId: string, event: Event,): void;
  closeReactionPicker(): void;
  moveReactionSelection(delta: 1 | -1,): void;
  focusReactionOption(index: number,): void;
  focusLastReactionOption(): void;
}
