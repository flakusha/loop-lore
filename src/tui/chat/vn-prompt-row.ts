// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The pending VN card block in the chat transcript: owns the fetched cards,
 * the exact rows rendered for them and the load sequence that drops stale
 * responses, and splices the block in and out of the host's transcript.
 */
import type { ChatMessage, } from "./types";
import {
  answerVnPrompt as answerVnPromptDispatch,
  formatVnPromptRows,
  loadVnPrompts,
  numberedOptions,
  type NumberedVnOption,
  type VnPrompt,
} from "./vn-prompts";

/** Widget state the VN block reads and writes (see `ChatWidget`). */
export interface VnPromptHost {
  chatId: string | null;
  sessionToken: string | undefined;
  /** Scene the VN card routes are queried about; the answer may repoint it. */
  vnSceneIndex: number;
  transcriptLines: string[];
  typingRow: number | null;
  streamRow: number | null;
  /** Index of the live thinking row when the host tracks one. */
  thinkingRow?: number | null;
  scrollToBottom(): void;
  showError(message: string,): void;
  addMessage(message: ChatMessage,): void;
}

export class VnPromptRow {
  /** Pending cards currently rendered as numbered transcript rows. */
  prompts: VnPrompt[] = [];
  /** Exact rows rendered for the pending block; the identity clear removes. */
  private rows: string[] = [];
  private loadSeq = 0;
  /** True while a decision POST is in flight; further keys are ignored. */
  private submitting = false;

  /** Drop the block and bump the sequence so in-flight loads go stale. */
  reset(): void {
    this.prompts = [];
    this.rows = [];
    this.loadSeq += 1;
  }

  /** The card a bare option number resolves to, or undefined when none matches. */
  resolve(value: string,): NumberedVnOption | undefined {
    if (!/^[0-9]+$/.test(value,)) { return undefined; }
    return numberedOptions(this.prompts,)[Number(value,) - 1];
  }

  /** Remove the exact rendered prompt block, wherever it now sits in the transcript. */
  private clear(host: VnPromptHost,): void {
    const rows = this.rows;
    this.rows = [];
    this.prompts = [];
    if (rows.length === 0) { return; }

    for (let start = host.transcriptLines.length - rows.length; start >= 0; start--) {
      if (!rows.every((row, i,) => host.transcriptLines[start + i] === row)) { continue; }
      host.transcriptLines.splice(start, rows.length,);
      // Rows appended after the block shift down; a row inside it is gone.
      const shift = (index: number | null,): number | null => {
        if (index === null || index < start) { return index; }
        return index < start + rows.length ? null : index - rows.length;
      };

      host.typingRow = shift(host.typingRow,);
      host.streamRow = shift(host.streamRow,);
      if (host.thinkingRow !== undefined) { host.thinkingRow = shift(host.thinkingRow ?? null,); }
      return;
    }
    // No exact match: leave rows alone rather than deleting unrelated history.
  }

  /** Replace the tail block with rows for the pending cards. */
  private set(host: VnPromptHost, prompts: VnPrompt[],): void {
    this.clear(host,);
    this.prompts = prompts;
    const rows = formatVnPromptRows(prompts,);
    host.transcriptLines.push(...rows,);
    this.rows = rows;
    host.scrollToBottom();
  }

  /** Fetch pending cards once and render them; stale/changed chats are ignored. */
  async refresh(host: VnPromptHost,): Promise<void> {
    const chatId = host.chatId;
    if (chatId === null) { return; }
    const seq = ++this.loadSeq;
    const prompts = await loadVnPrompts({
      chatId,
      sessionToken: host.sessionToken,
      sceneIndex: host.vnSceneIndex,
      // Only the load that is still current may surface its failure.
      onError: (message,) => {
        if (seq === this.loadSeq && chatId === host.chatId) { host.showError(message,); }
      },
    },);

    if (seq !== this.loadSeq || chatId !== host.chatId) { return; }
    // A live typing/stream row owns the tail; do not splice it away.
    if (host.typingRow !== null || host.streamRow !== null || host.thinkingRow != null) { return; }
    this.set(host, prompts,);
  }

  /** POST the number's decision; the resolved card becomes plain history. */
  async answer(host: VnPromptHost, target: NumberedVnOption,): Promise<void> {
    // One decision at a time: extra keys during the in-flight POST are ignored
    // until it settles (success clears the block, failure re-arms below).
    if (this.submitting) { return; }
    const chatId = host.chatId;
    if (chatId === null) { return; }
    this.submitting = true;
    try {
      const seq = this.loadSeq;
      const result = await answerVnPromptDispatch({
        chatId,
        sessionToken: host.sessionToken,
        sceneIndex: host.vnSceneIndex,
        prompt: target.prompt,
        option: target.option,
        onError: (message,) => {
          if (seq === this.loadSeq && chatId === host.chatId) { host.showError(message,); }
        },
      },);

      if (seq !== this.loadSeq || chatId !== host.chatId) { return; }
      if (!result.ok) {
        if (result.reason === "pending_choice" || result.reason === "pending_question") {
          if (result.sceneIndex !== undefined) { host.vnSceneIndex = result.sceneIndex; }
          if (result.prompts !== undefined) { this.set(host, result.prompts,); }
        }

        host.showError(result.error,);
        return;
      }

      if (result.sceneIndex !== undefined) { host.vnSceneIndex = result.sceneIndex; }
      this.clear(host,);
      host.addMessage({ id: crypto.randomUUID(), role: "system", content: result.data, },);
      if (result.prompts !== undefined) {
        this.set(host, result.prompts,);
        return;
      }

      await this.refresh(host,);
    } finally {
      this.submitting = false;
    }
  }
}
