// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 570
/**
 * TUI Chat Widget (pi-tui)
 *
 * Message transcript (follow-tail ScrollView), slash-command completion strip
 * and a single-line input framed at the bottom. The API wiring (send / load /
 * auth headers) and the message line formatting live in sibling dispatcher
 * modules (api / display) threaded with an explicit `ChatHost` handle.
 *
 * Focus is delegated: the widget owns two focus targets (`input`,
 * `transcript`) and asks the host to move the keyboard between them through
 * `options.onFocusRequest`; Tab cycling lives in `handleTab`, invoked by the
 * shell's global key router.
 */
import { TUI_DEFAULTS, } from "../../config/sections/tui";
import { tagsToAnsi, } from "../ansi";
import { renderFramed, } from "../frame";
import { escapeMarkup, } from "../markup";
import { type Component, truncateToWidth, } from "../pi";
import {
  cancelGeneration,
  generateImage as generateImageDispatch,
  handleSend as handleSendDispatch,
  loadCommands,
  loadMessages as loadMessagesDispatch,
  uploadAsset as uploadAssetDispatch,
} from "./api";
import type { CommandDescriptor, ImageGenResult, MessageAttachment, UploadResult, } from "./api";
import { routeClientCommand, } from "./client-commands";
import { CommandCompleter, } from "./commands";
import { formatMessageLine, wrapTaggedLines, } from "./display";
import { dispatchGroupCommand, GROUP_COMMANDS, } from "./group-commands";
import { ChatInputField, } from "./input-field";
import { dispatchModerationCommand, MODERATION_COMMANDS, } from "./moderation-commands";
import { applyStreamRow, } from "./stream-row";
import { TranscriptPane, } from "./transcript";
import type { ActiveSend, ChatHost, ChatMessage, ChatWidgetOptions, } from "./types";
import {
  answerVnPrompt as answerVnPromptDispatch,
  formatVnPromptRows,
  loadVnPrompts,
  numberedOptions,
  type NumberedVnOption,
  type VnPrompt,
} from "./vn-prompts";

export { API_BASE, } from "./api";
export type { ChatMessage, ChatWidgetOptions, } from "./types";

/** Typing placeholder row, in blessed-tag form like every other row. */
const TYPING_ROW = "{italic}{yellow}... typing{/yellow}{/italic}";

/** Client-only commands advertised next to the live server registry. */
const CLIENT_COMMANDS: CommandDescriptor[] = [...GROUP_COMMANDS, ...MODERATION_COMMANDS,];

/** */
export class ChatWidget implements Component, ChatHost {
  readonly input: ChatInputField = new ChatInputField();
  readonly transcript: TranscriptPane = new TranscriptPane();
  /** Rows currently in the transcript (blessed-tagged, pre-ANSI conversion). */
  transcriptLines: string[] = [];
  chatId: string | null = null;
  messages: ChatMessage[] = [];
  /** Row the typing placeholder occupies, or null when none is showing.
   * `hideTyping` removes THIS row, not the tail — after a load or an error line
   * the tail is a real message, and popping it lost one per send. */
  private typingRow: number | null = null;
  /** Row the live generation snapshot occupies; replaced on every token. */
  private streamRow: number | null = null;
  /** In-flight send (abort hook + chat id), or null when idle. */
  private activeSend: ActiveSend | null = null;
  isSending = false;
  sessionToken: string | undefined;
  sendTimeoutMs: number;
  private completer: CommandCompleter;
  private completionHint = "";
  private focus: "input" | "transcript" = "input";
  private readonly onFocusRequest?: (target: Component,) => void;
  private readonly requestRenderHook: () => void;
  /** Total rows the widget may occupy; the shell updates it on resize. */
  private bodyHeight = 20;
  private renderWidth = 80;
  /** Wrapped tagged rows; ANSI conversion happens in applyTranscript each render. */
  private wrappedRows: string[] = [];
  private onChatChange?: (chatId: string,) => void;
  private onAssetsRefresh: () => void;
  private linkAsset?: (assetId: string,) => Promise<boolean>;
  /** Scene the VN card routes are queried about; no scene renderer in the TUI. */
  vnSceneIndex = 0;
  /** Pending cards currently rendered as numbered transcript rows. */
  private vnPrompts: VnPrompt[] = [];
  /** Exact rows rendered for the pending block; the identity clear removes. */
  private vnPromptRows: string[] = [];
  private vnLoadSeq = 0;

  /** @returns row count of the transcript, placeholder included. */
  get itemCount(): number {
    return this.transcriptLines.length;
  }

  /** */
  constructor(options: ChatWidgetOptions = {},) {
    // Normalize empty string to undefined (mirrors the frontend `if (token)`
    // pattern in src/frontend/fe-fetch.ts:41): an accidental `""` must not
    // ship as `Bearer ` and trip 401s.
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.sendTimeoutMs = options.sendTimeoutMs ?? TUI_DEFAULTS.sendTimeoutMs;
    this.onChatChange = options.onChatChange;
    this.onFocusRequest = options.onFocusRequest;
    this.requestRenderHook = options.onRequestRender ?? ((): void => {
      /* no host wired: tests drive render() directly */
    });

    this.onAssetsRefresh = options.onAssetsRefresh ?? ((): void => {
      /* no sidebar wired: refresh is a host responsibility */
    });

    this.linkAsset = options.linkAsset;

    this.completer = new CommandCompleter({
      loadRegistry: async () => {
        const registry = await loadCommands(this.sessionToken, this.chatId,);
        return registry.ok ? { ok: true, data: [...registry.data, ...CLIENT_COMMANDS,], } : registry;
      },
      onChange: () => {
        this.completionHint = this.completer.hint() ?? "";
        this.requestRender();
      },
    },);

    // Re-filter as the user types; the field calls back after every applied
    // keystroke (see ChatInputField).
    this.input.onChange = () => {
      this.completer.update(this.input.getValue(),);
    };

    this.input.onSubmit = (value: string,) => {
      this.handleSubmit(value,);
    };
  }

  // ── Component ───────────────────────────────────────────────

  /** @param width */
  render(width: number,): readonly string[] {
    const strip = this.completionHint
      ? truncateToWidth(tagsToAnsi(`{cyan-fg}${this.completionHint}{/cyan-fg}`,), width,)
      : "";

    const framed = renderFramed({
      title: "",
      rows: this.input.render(Math.max(0, width - 2,),),
      width,
      color: "cyan",
    },);

    // The multi-line editor grows with its buffer: the transcript gets every
    // row the completion strip (1) and the framed input do not need.
    this.transcript.setHeight(Math.max(1, this.bodyHeight - 1 - framed.length,),);
    if (width !== this.renderWidth) { this.rewrapTranscript(width,); }
    this.applyTranscript();

    return [...this.transcript.render(width,), strip, ...framed,];
  }

  // ── Focus ───────────────────────────────────────────────────

  /** Point the keyboard at the input box. Safe to call repeatedly. */
  focusInput(): void {
    this.focus = "input";
    this.onFocusRequest?.(this.input,);
  }

  /** @returns `true` while the input field owns the keyboard. */
  isInputFocused(): boolean {
    return this.focus === "input";
  }

  /**
   * Tab: a live completion owns it while one is on offer; with nothing to
   * complete Tab keeps its input <-> transcript switch. Routed here by the
   * shell's global key handler.
   */
  handleTab(): void {
    if (this.completer.cycle()) {
      this.requestRender();
      return;
    }

    if (this.focus === "input") {
      this.focus = "transcript";
      this.onFocusRequest?.(this.transcript,);
    } else {
      this.focusInput();
    }
  }

  /**
   * @param token
   */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** Register or clear the in-flight send abort hook (from the API dispatcher). */
  setActiveSend(send: ActiveSend | null,): void {
    this.activeSend = send;
  }

  /** Cancel the in-flight turn: abort locally, then ask the server to stop it. */
  async cancelSend(): Promise<void> {
    const active = this.activeSend;
    const chatId = active?.chatId ?? this.chatId;
    const wasSending = this.isSending;
    this.activeSend = null;
    active?.abort();
    if (!wasSending || !chatId) { return; }
    await cancelGeneration(chatId, this.sessionToken,);
  }

  // ── Chat selection ──────────────────────────────────────────

  /**
   * @param chatId
   */
  setChatId(chatId: string,): void {
    this.chatId = chatId;
    this.typingRow = null;
    this.clearMessages();
    this.onChatChange?.(chatId,);
  }

  /**
   * @returns currently-scoped chat id, or `null` when none.
   */
  getChatId(): string | null {
    return this.chatId;
  }

  // ── Message display ─────────────────────────────────────────

  /** Re-wrap tagged rows to `width`, keeping the tagged text until render. */
  private rewrapTranscript(width: number,): void {
    this.renderWidth = width;
    this.wrappedRows = wrapTaggedLines(this.transcriptLines, Math.max(1, width - 1,),);
  }

  /** Convert wrapped tagged rows with the current theme and hand them to scroll. */
  private applyTranscript(): void {
    this.transcript.scroll.setLines(this.wrappedRows.map((line,) => tagsToAnsi(line,)),);
  }

  /** Rewrap after a transcript change, apply, and repaint. */
  private syncTranscript(): void {
    this.rewrapTranscript(this.renderWidth,);
    this.applyTranscript();
    this.requestRender();
  }

  /**
   * @param message - chat message to append to the transcript
   */
  addMessage(message: ChatMessage,): void {
    this.messages.push(message,);
    this.transcriptLines.push(formatMessageLine(message,),);
    this.scrollToBottom();
  }

  /**
   * Replace the rendered transcript with `messages` and scroll to its last row.
   * @param messages - the page `loadMessages` read, or an empty list
   */
  setMessages(messages: ChatMessage[],): void {
    this.messages = messages;
    // A fresh transcript has no typing placeholder: whatever row one held is
    // gone with the old rows.
    this.typingRow = null;
    this.streamRow = null;
    this.vnPrompts = [];
    this.vnPromptRows = [];
    this.vnLoadSeq += 1;
    this.transcriptLines = Array.from(messages, (msg,) => formatMessageLine(msg,),);
    this.scrollToBottom();
  }

  /** Clear the transcript rows and message list. */
  clearMessages(): void {
    this.messages = [];
    this.typingRow = null;
    this.streamRow = null;
    this.vnPrompts = [];
    this.vnPromptRows = [];
    this.vnLoadSeq += 1;
    this.transcriptLines = [];
    this.syncTranscript();
  }

  /** Scroll the transcript to the last row and re-render. */
  scrollToBottom(): void {
    this.syncTranscript();
    this.transcript.scroll.scrollToBottom();
  }

  /** Append a "…typing" placeholder and re-render. */
  showTyping(): void {
    if (this.typingRow !== null) { return; }
    this.typingRow = this.transcriptLines.length;
    this.transcriptLines.push(TYPING_ROW,);
    this.scrollToBottom();
  }

  /** Remove the "…typing" placeholder if present, then re-render. */
  hideTyping(): void {
    const row = this.typingRow;
    if (row === null) { return; }

    this.typingRow = null;
    this.transcriptLines.splice(row, 1,);
    this.scrollToBottom();
  }

  /**
   * Show the latest generation snapshot in one row, replacing the previous
   * one. `null` removes the row (stream done, error or send settled).
   * @param content - plain text from the SSE stream, or null to clear
   */
  setStreamContent(content: string | null,): void {
    this.streamRow = applyStreamRow(this.streamRow, this.transcriptLines, content,);
    this.scrollToBottom();
  }

  /**
   * @param message - error text to append in red
   */
  showError(message: string,): void {
    this.transcriptLines.push(`{red-fg}⚠ Error: ${escapeMarkup(message,)}{/red-fg}`,);
    this.scrollToBottom();
  }
  /** Remove the exact rendered prompt block, wherever it now sits in the transcript. */
  private clearVnPrompts(): void {
    const rows = this.vnPromptRows;
    this.vnPromptRows = [];
    this.vnPrompts = [];
    if (rows.length === 0) { return; }

    for (let start = this.transcriptLines.length - rows.length; start >= 0; start--) {
      if (!rows.every((row, i,) => this.transcriptLines[start + i] === row)) { continue; }
      this.transcriptLines.splice(start, rows.length,);
      // Rows appended after the block shift down; a row inside it is gone.
      const shift = (index: number | null,): number | null => {
        if (index === null || index < start) { return index; }
        return index < start + rows.length ? null : index - rows.length;
      };

      this.typingRow = shift(this.typingRow,);
      this.streamRow = shift(this.streamRow,);
      return;
    }
    // No exact match: leave rows alone rather than deleting unrelated history.
  }

  /** Replace the tail block with rows for the pending cards. */
  private setVnPrompts(prompts: VnPrompt[],): void {
    this.clearVnPrompts();
    this.vnPrompts = prompts;
    const rows = formatVnPromptRows(prompts,);
    this.transcriptLines.push(...rows,);
    this.vnPromptRows = rows;
    this.scrollToBottom();
  }

  /** Fetch pending cards once and render them; stale/changed chats are ignored. */
  async refreshVnPrompts(): Promise<void> {
    const chatId = this.chatId;
    if (chatId === null) { return; }
    const seq = ++this.vnLoadSeq;
    const prompts = await loadVnPrompts({
      chatId,
      sessionToken: this.sessionToken,
      sceneIndex: this.vnSceneIndex,
    },);

    if (seq !== this.vnLoadSeq || chatId !== this.chatId) { return; }
    // A live typing/stream row owns the tail; do not splice it away.
    if (this.typingRow !== null || this.streamRow !== null) { return; }
    this.setVnPrompts(prompts,);
  }

  /** A bare option number resolves a pending card instead of sending a message. */
  private tryAnswerVnPrompt(value: string,): boolean {
    if (!/^[0-9]+$/.test(value,)) { return false; }
    const target = numberedOptions(this.vnPrompts,)[Number(value,) - 1];
    if (target === undefined) { return false; }
    this.input.setValue("",);
    this.completer.update("",);
    void this.answerVnPrompt(target,);
    return true;
  }

  /** POST the number's decision; the resolved card becomes plain history. */
  private async answerVnPrompt(target: NumberedVnOption,): Promise<void> {
    const chatId = this.chatId;
    if (chatId === null) { return; }
    const seq = this.vnLoadSeq;
    const result = await answerVnPromptDispatch({
      chatId,
      sessionToken: this.sessionToken,
      sceneIndex: this.vnSceneIndex,
      prompt: target.prompt,
      option: target.option,
    },);

    if (seq !== this.vnLoadSeq || chatId !== this.chatId) { return; }
    if (!result.ok) {
      if (result.reason === "pending_choice" || result.reason === "pending_question") {
        if (result.sceneIndex !== undefined) { this.vnSceneIndex = result.sceneIndex; }
        if (result.prompts !== undefined) { this.setVnPrompts(result.prompts,); }
      }

      this.showError(result.error,);
      return;
    }

    if (result.sceneIndex !== undefined) { this.vnSceneIndex = result.sceneIndex; }
    this.clearVnPrompts();
    this.addMessage({ id: crypto.randomUUID(), role: "system", content: result.data, },);
    if (result.prompts !== undefined) {
      this.setVnPrompts(result.prompts,);
      return;
    }

    await this.refreshVnPrompts();
  }

  /** @inheritdoc */
  requestRender(): void {
    this.requestRenderHook();
  }

  /**
   * @param height - total rows the shell allocated to the chat column
   */
  setBodyHeight(height: number,): void {
    this.bodyHeight = Math.max(5, height,);
  }

  // ── Submission ──────────────────────────────────────────────

  /**
   * Enter in the input: commit a highlighted completion, dispatch the
   * client-side `/image` and `/upload` flows, or send the message.
   * @param value - the input field's current value
   */
  private handleSubmit(value: string,): void {
    const committed = this.completer.accept();
    if (committed !== null) {
      this.input.setValue(committed,);
      this.completer.update(committed,);
      this.requestRender();
      return;
    }

    const trimmed = value.trim();
    if (this.tryAnswerVnPrompt(trimmed,)) {
      this.requestRender();
      return;
    }

    // Client-side image-gen and upload: the TUI cannot rely on the web
    // frontend's command-action dispatch, so `/image` and `/upload` are
    // handled here. Anything else goes through the normal send path (the
    // server still dispatches its own `/image` command for other clients).
    // HTTP-backed branch/character commands are not message text for the LLM.
    if (/^\/(branch|fork|branches|switch|split|reunite|side|chars)(\s|$)/.test(trimmed,)) {
      this.input.setValue("",);
      this.completer.update("",);
      void routeClientCommand(this, trimmed,);
      return;
    }

    if (/^\/(group|participants|impersonate|mention|hide|delete|queue)(\s|$)/.test(trimmed,)) {
      this.input.setValue("",);
      void this.routeGroupModeration(trimmed,);
      return;
    }

    if (trimmed.startsWith("/image ",)) {
      this.input.setValue("",);
      void this.generateImageFlow(trimmed.slice("/image ".length,),);
      return;
    }

    if (trimmed.startsWith("/upload ",)) {
      this.input.setValue("",);
      void this.uploadFlow(trimmed.slice("/upload ".length,),);
      return;
    }

    if (trimmed && !this.isSending) {
      void this.handleSend(trimmed,);
      // Clear only what was actually dispatched. A send already in flight can
      // run for minutes, and clearing here threw away whatever the user typed
      // while waiting for it.
      this.input.setValue("",);
      this.completer.update("",);
    }

    this.requestRender();
  }

  /**
   * Group-chat and moderation commands are thin HTTP commands; each
   * dispatcher returns `false` for anything it does not own.
   * @param text - trimmed input starting with `/`
   */
  private async routeGroupModeration(text: string,): Promise<void> {
    if (!(await dispatchGroupCommand(this, text,))) {
      await dispatchModerationCommand(this, text,);
    }
  }

  // ── API wiring ─────────────────────────────────────────────────

  /**
   * Send message via POST /api/chats/:id/messages.
   * Shows typing indicator, adds user message + assistant auto-reply.
   * @param text - user message body
   * @param attachments - optional asset ids the sent message carries
   * @returns resolves after dispatching to the API and updating local state.
   */
  async handleSend(text: string, attachments?: MessageAttachment[],): Promise<void> {
    // The editor clears its buffer before onSubmit runs; disabling submit
    // keeps whatever the user types during the turn instead of dropping it.
    this.input.disableSubmit = true;
    try {
      return await handleSendDispatch(this, text, attachments,);
    } finally {
      this.input.disableSubmit = false;
    }
  }

  /**
   * Generate an image from a prompt and report the result in-transcript.
   *
   * The server links the output to the active chat, so the F2 sidebar shows
   * it on its next load — no follow-up action needed to keep the asset.
   * @param prompt - the image prompt
   * @returns the generation result
   */
  async generateImage(prompt: string,): Promise<ImageGenResult> {
    return generateImageDispatch(this, prompt,);
  }

  /**
   * Upload a local file as an asset and report the result in-transcript.
   * @param filePath - local path to upload
   * @returns the upload result
   */
  async uploadAsset(filePath: string,): Promise<UploadResult> {
    return uploadAssetDispatch(this, filePath,);
  }

  /**
   * Link a freshly uploaded asset to the active chat.
   * @param assetId - the uploaded asset's id
   * @returns `true` when the link was created
   */
  private async linkUploadedAsset(assetId: string,): Promise<boolean> {
    // Absent when the widget is built bare (unit tests, or a host without
    // a sidebar) — the caller reports the id and skips the link step.
    if (this.linkAsset == null) { return false; }
    return this.linkAsset(assetId,);
  }

  /**
   * `/image` submit flow: generate, then report the asset in-transcript.
   * @param prompt - the image prompt
   */
  private async generateImageFlow(prompt: string,): Promise<void> {
    this.showTyping();
    try {
      const result = await this.generateImage(prompt,);
      this.hideTyping();
      if (!result.ok) {
        this.showError(result.error,);
        return;
      }

      // The server linked the output to the chat on persist — pull it into
      // the sidebar now so the asset is actually there, not just promised.
      this.onAssetsRefresh();
      const names = result.assets.map((a,) => a.filename).join(", ",);
      this.addMessage({
        id: crypto.randomUUID(),
        role: "system",
        content: `Image ready: ${names || "(no assets returned)"} — Enter in the F2 assets sidebar attaches it.`,
      },);
    } catch (error) {
      this.hideTyping();
      this.showError(`Network error: ${(error as Error).message}`,);
    }
  }

  /**
   * `/upload` submit flow: upload, link to the chat, report in-transcript.
   * @param filePath - local path to upload
   */
  private async uploadFlow(filePath: string,): Promise<void> {
    this.showTyping();
    try {
      const result = await this.uploadAsset(filePath,);
      this.hideTyping();
      if (!result.ok) {
        this.showError(result.error,);
        return;
      }

      // Uploads create unlinked assets, invisible to the chat-scoped
      // sidebar. Linking here keeps upload-to-attach one step; failures
      // surface inline and keep the unlinked id recoverable from the
      // transcript line.
      const linked = await this.linkUploadedAsset(result.assetId,);
      this.onAssetsRefresh();
      this.addMessage({
        id: crypto.randomUUID(),
        role: "system",
        content: linked
          ? `Uploaded ${result.assetId} — Enter in the F2 sidebar attaches it to this chat.`
          : `Uploaded ${result.assetId} but linking to this chat failed — attach it from the Web UI.`,
      },);
    } catch (error) {
      this.hideTyping();
      this.showError(`Network error: ${(error as Error).message}`,);
    }
  }

  /**
   * Load the chat's newest page from GET /api/chats/:id/messages into the list.
   * @returns resolves once the list holds that page.
   */
  async loadMessages(): Promise<void> {
    await loadMessagesDispatch(this,);
    await this.refreshVnPrompts();
  }
}
