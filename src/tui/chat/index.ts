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
import type { ImageGenOptions, } from "../../frontend/alpine/image-gen-options";
import { asError, } from "../../utils";
import { tagsToAnsi, } from "../ansi";
import { renderFramed, } from "../frame";
import { escapeMarkup, } from "../markup";
import { type Component, truncateToWidth, } from "../pi";
import {
  cancelGeneration,
  generateImage as generateImageDispatch,
  getGenerationStatus,
  getOwnActiveCount,
  getQuotaState,
  getVideoJobStatus,
  loadCommands,
  loadEarlierMessages as loadEarlierMessagesDispatch,
  loadMessages as loadMessagesDispatch,
  parseImageGenFlags,
  uploadAsset as uploadAssetDispatch,
} from "./api";
import type {
  CommandDescriptor,
  ImageGenResult,
  MessageAttachment,
  UploadResult,
} from "./api";
import { formatBattleCardRows, parseBattleSummaryMessage, } from "./battle-card";
import { BattleCards, } from "./battle-cards";
import { BattleHistory, } from "./battle-history";
import type { BattleActionPayload, } from "./battle-types";
import { routeClientCommand, } from "./client-commands";
import { CommandCompleter, } from "./commands";
import { formatMessageLine, wrapTaggedLines, } from "./display";
import { dispatchGroupCommand, GROUP_COMMANDS, } from "./group-commands";
import { ChatInputField, } from "./input-field";
import { MESSAGE_TOOLS_COMMANDS, } from "./message-tools-commands";
import { dispatchModerationCommand, MODERATION_COMMANDS, } from "./moderation-commands";
import { handleSend as handleSendDispatch, } from "./send";
import { applyStreamRow, } from "./stream-row";
import { TranscriptPane, } from "./transcript";
import type { ActiveSend, ChatHost, ChatMessage, ChatPaging, ChatWidgetOptions, } from "./types";
import { hideWorkingRow, showWorkingRow, WorkingRow, } from "./typing-row";
import { VnPromptRow, } from "./vn-prompt-row";

export { API_BASE, } from "./api";
export type { ChatMessage, ChatWidgetOptions, } from "./types";

/** Client-only commands advertised next to the live server registry. */
const CLIENT_COMMANDS: CommandDescriptor[] = [
  ...GROUP_COMMANDS,
  ...MODERATION_COMMANDS,
  ...MESSAGE_TOOLS_COMMANDS,
];

/** */
export class ChatWidget implements Component, ChatHost {
  readonly input: ChatInputField = new ChatInputField();
  readonly transcript: TranscriptPane = new TranscriptPane();
  /** Terminal battles seen live; cards attach to their summary messages. */
  readonly battleCards: BattleCards = new BattleCards();
  /** History cards and their lazy full-log payloads, cleared with the transcript. */
  readonly battleHistory: BattleHistory = new BattleHistory({
    cards: this.battleCards,
    messages: () => this.messages,
    chatId: () => this.chatId,
    sessionToken: () => this.sessionToken,
    requestRender: () => this.requestRender(),
  },);
  /** Rows currently in the transcript (blessed-tagged, pre-ANSI conversion). */
  transcriptLines: string[] = [];
  chatId: string | null = null;
  messages: ChatMessage[] = [];
  /** Row the typing placeholder occupies, or null when none is showing.
   * `hideTyping` removes THIS row, not the tail — after a load or an error line
   * the tail is a real message, and popping it lost one per send. */
  typingRow: number | null = null;
  /** Elapsed clock + repaint for the working row. */
  private readonly working = new WorkingRow();
  /** Paging cursor of the loaded transcript window (set by loadMessages). */
  paging?: ChatPaging;
  /** Row the live generation snapshot occupies; replaced on every token. */
  streamRow: number | null = null;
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
  /** Pending VN cards: fetched rows, block identity and the load sequence. */
  private readonly vn = new VnPromptRow();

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

    // Scrolling up past the first loaded row pulls the previous page in.
    this.transcript.onReachTop = () => {
      void this.loadEarlierMessages();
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
  syncTranscript(): void {
    this.rewrapTranscript(this.renderWidth,);
    this.applyTranscript();
    this.requestRender();
  }

  /**
   * @param message - chat message to append to the transcript
   */
  addMessage(message: ChatMessage,): void {
    this.messages.push(message,);
    this.transcriptLines.push(this.messageRows(message,),);
    this.scrollToBottom();
  }

  /** Remember a terminal battle so its summary message renders as one card. */
  rememberBattlePayload(payload: BattleActionPayload, messageText: string,): void {
    this.battleCards.remember(payload, messageText,);
  }

  /**
   * Rows for one message: the grouped battle card when the message belongs to
   * a remembered battle, the plain line otherwise. Every entry point goes
   * through here, so a message has exactly one representation.
   */
  private messageRows(message: ChatMessage,): string {
    const entry = this.battleCards.forMessage(message,) ?? this.battleHistory.entryFor(message,);
    if (!entry) { return formatMessageLine(message,); }

    const parsed = parseBattleSummaryMessage(message.content,);
    const rows: string[] = [];
    if (parsed?.prefix) { rows.push(formatMessageLine({ ...message, content: parsed.prefix, },),); }
    rows.push(...formatBattleCardRows(entry,),);
    return rows.join("\n",);
  }

  /**
   * Prepend an older page above the transcript, keeping the tail and the
   * reader's place. Rows already present (matched by id) are dropped, so a
   * retried page cannot duplicate history.
   * @param messages - the older page, oldest first
   */
  prependMessages(messages: ChatMessage[],): void {
    const known = new Set(this.messages.map((message,) => message.id),);
    const fresh = messages.filter((message,) => !known.has(message.id,));
    if (fresh.length === 0) { return; }

    this.messages = [...fresh, ...this.messages,];
    this.transcriptLines.unshift(...fresh.map((message,) => this.messageRows(message,)),);
    if (this.typingRow !== null) { this.typingRow += fresh.length; }
    if (this.streamRow !== null) { this.streamRow += fresh.length; }

    const before = this.wrappedRows.length;
    this.rewrapTranscript(this.renderWidth,);
    this.applyTranscript();
    // Keep the same content under the viewport: the prepended rows pushed it down.
    this.transcript.scroll.setScrollOffset(
      this.transcript.scroll.getScrollOffset() + this.wrappedRows.length - before,
    );

    this.requestRender();
  }

  /**
   * Append a one-line tool-call summary as chrome (gray, not a chat message).
   * @param summary - single-line text from the stream
   */
  addToolRow(summary: string,): void {
    this.transcriptLines.push(`{gray}🛠 ${escapeMarkup(summary,)}{/gray}`,);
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
    this.working.stop();
    this.typingRow = null;
    this.streamRow = null;
    this.vn.reset();
    this.transcriptLines = Array.from(messages, (msg,) => this.messageRows(msg,),);
    this.scrollToBottom();
  }

  /** Clear the transcript rows and message list. */
  clearMessages(): void {
    this.messages = [];
    this.battleCards.clear();
    this.battleHistory.clear();
    this.paging = undefined;
    this.working.stop();
    this.typingRow = null;
    this.streamRow = null;
    this.vn.reset();
    this.transcriptLines = [];
    this.syncTranscript();
  }

  /** Scroll the transcript to the last row and re-render. */
  scrollToBottom(): void {
    this.syncTranscript();
    this.transcript.scroll.scrollToBottom();
  }

  /**
   * Append the working placeholder and re-render. While it is up the row
   * counts elapsed seconds; `cancelable` adds the Esc hint for a send.
   * @param cancelable - whether Esc aborts the work behind the row
   */
  showTyping(cancelable = false,): void {
    showWorkingRow(this, this.working, cancelable,);
  }

  /** Remove the working placeholder if present, then re-render. */
  hideTyping(): void {
    hideWorkingRow(this, this.working,);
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
  /** Fetch pending cards once and render them; stale/changed chats are ignored. */
  async refreshVnPrompts(): Promise<void> {
    await this.vn.refresh(this,);
  }

  /** A bare option number resolves a pending card instead of sending a message. */
  private tryAnswerVnPrompt(value: string,): boolean {
    const target = this.vn.resolve(value,);
    if (target === undefined) { return false; }
    this.input.setValue("",);
    this.completer.update("",);
    void this.vn.answer(this, target,);
    return true;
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

    if (
      /^\/(react|clear-reactions|poll|polls|vote|close-poll|seen|edit|pins|pin|unpin|pending|answer|dismiss-pending)(\s|$)/
        .test(
          trimmed,
        )
    ) {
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

    if (trimmed.startsWith("/image ",) || trimmed === "/image") {
      const parsed = parseImageGenFlags(trimmed.slice("/image".length,),);
      this.input.setValue("",);
      if (parsed.invalidFlags.length > 0) {
        this.showError(`Unsupported or invalid image flag: ${parsed.invalidFlags.join(", ",)}`,);
        return;
      }

      void this.generateImageFlow(parsed.prompt, parsed.options,);
      return;
    }

    if (trimmed === "/gen" || trimmed.startsWith("/gen ",)) {
      this.input.setValue("",);
      void this.generationStatusFlow(trimmed.slice("/gen".length,).trim(),);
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
  async generateImage(prompt: string, options?: Partial<ImageGenOptions>,): Promise<ImageGenResult> {
    return generateImageDispatch(this, prompt, options,);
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
  private async generateImageFlow(
    prompt: string,
    options?: Partial<ImageGenOptions>,
  ): Promise<void> {
    this.showTyping();
    try {
      const result = await this.generateImage(prompt, options,);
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
      this.showError(`Network error: ${asError(error,).message}`,);
    }
  }

  /**
   * `/gen [videoJobId]` — print active count, quota gauges and chat status,
   * plus one video job's status when an id is supplied.
   * @param jobId - optional video generation job id
   */
  private async generationStatusFlow(jobId: string,): Promise<void> {
    const lines: string[] = [];
    const active = await getOwnActiveCount(this.sessionToken,);
    const quota = await getQuotaState(this.sessionToken,);
    lines.push(
      active.ok
        ? `Active generations: ${active.data.count}`
        : `Active generations unavailable: ${active.error}`,
    );

    if (quota.ok) {
      const over = quota.data.resources.filter((r,) => r.overQuota);
      lines.push(
        `Quota resources: ${quota.data.resources.length}${over.length > 0 ? ` · ${over.length} over quota` : ""}`,
      );
    } else {
      lines.push(`Quota state unavailable: ${quota.error}`,);
    }

    if (this.chatId) {
      const status = await getGenerationStatus(this.chatId, this.sessionToken,);
      lines.push(
        status.ok
          ? `This chat: ${status.data.isActive ? `generating (${status.data.generation?.status ?? "active"})` : "idle"}`
          : `Chat status unavailable: ${status.error}`,
      );
    }

    if (jobId) {
      const video = await getVideoJobStatus(jobId, this.sessionToken,);
      lines.push(
        video.ok
          ? `Video job ${video.data.jobId}: ${video.data.status}${video.data.error ? ` (${video.data.error})` : ""}`
          : `Video job unavailable: ${video.error}`,
      );
    }

    this.addMessage({ id: crypto.randomUUID(), role: "system", content: lines.join("\n",), },);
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
      this.showError(`Network error: ${asError(error,).message}`,);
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

  /**
   * Pull the page above the loaded window, when the chat has one.
   * @returns resolves once the older page is in the transcript
   */
  async loadEarlierMessages(): Promise<void> {
    await loadEarlierMessagesDispatch(this,);
  }
}
