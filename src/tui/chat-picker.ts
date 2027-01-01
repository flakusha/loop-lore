// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 740
/**
 * TUI Chat Picker (pi-tui)
 *
 * Full-screen overlay listing the user's chats; Enter binds the chat through
 * the host's `onSelect` (the same `ChatWidget.setChatId` path the web client
 * uses), `c` opens an inline create-chat prompt. Shown by the shell via
 * `TUI.showOverlay(this, { fullscreen: true })`; the shell also routes its
 * global Esc chain through `dismiss()`.
 */

import { asError, jsonParseOr, safeFetch, } from "../utils";
import { tagsToAnsi, } from "./ansi";
import { API_BASE, } from "./chat";
import { createChat, } from "./chat-create-api";
import { ChatInputField, } from "./chat/input-field";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { MenuList, } from "./menu";
import { type Component, type Focusable, matchesKey, } from "./pi";

/** One row of GET /api/v1/chats, narrowed to what the picker renders. */
export interface ChatSummary {
  id: string;
  name: string;
  type?: string | null;
  is_pinned?: string | null;
  updated_at?: string | null;
}

/**
 * Leading marker for a chat row, or an empty string.
 *
 * `is_pinned` is the PinnedState enum (src/db/enums-core/flags.ts): `archived`
 * is a third state, and rendering it bare listed archived chats as live ones.
 * @param state - the row's `is_pinned` value, when the route returned one
 * @returns the marker to prefix the row with
 */
function pinnedTag(state: string | null | undefined,): string {
  switch (state) {
    case "pinned":
      return "{bold-fg3}[pinned]{/bold-fg3} ";
    case "archived":
      return "{gray}[archived]{/gray} ";
    default:
      return "";
  }
}

/** Envelope shape returned by GET /api/v1/chats. */
export interface ChatListEnvelope {
  data: ChatSummary[];
}

/** One row of GET /api/v1/chats/joinable, narrowed to what the picker renders. */
export interface JoinableChatSummary {
  chatId: string;
  chatName: string;
  participantCount: number;
  lastActiveAt: string | null;
}

/** Active chat list source in the picker. */
export type ChatPickerMode = "mine" | "joinable";

/** Chat-list ordering; `s` toggles between most-recent and name-ascending. */
export type ChatSortMode = "recent" | "name";

/** Result of a chat-list fetch, mirroring the harness API module. */
export type ChatListResult =
  | { ok: true; data: ChatSummary[] }
  | { ok: false; error: string };

/** Empty-state row. */
export const NO_CHATS_MESSAGE = "No chats yet | c: create";

/** Status line while the create prompt is open; `c` is bound on the list. */
export const CREATE_STATUS = "New chat name | Enter: create | Esc: cancel";

/** Status line while the chat filter is being typed; Esc clears it. */
export const FILTER_STATUS = "Filter by name or id | Enter: apply | Esc: clear";

/** Status line while the open-by-id prompt is active. */
export const OPEN_BY_ID_STATUS = "Open chat id | Enter: open | Esc: cancel";

/** Status line while a join request is in flight. */
export const JOINING_STATUS = "Joining…";

/** Status line for a commit already in flight; the prompt is gone. */
export const CREATING_STATUS = "Creating…";

/** Status line on the template step; Enter uses the highlight, Esc skips it. */
export const CREATE_TEMPLATE_STATUS = "Template | Enter: use | Esc: skip";

/** One row of GET /api/v1/chat-setup-templates, narrowed to the picker. */
export interface ChatPickerTemplate {
  id: string;
  name: string;
}

let _fetch = safeFetch;
let _createChat = createChat;
const defaultJoinChat = (
  chatId: string,
  sessionToken: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> => joinChatRequest(chatId, sessionToken,);

let _joinChat: typeof defaultJoinChat = defaultJoinChat;

/**
 * Swap the chat-list fetcher. Tests use this instead of `mock.module`.
 * @param fn
 */
export function setFetch(fn: typeof safeFetch,): void {
  _fetch = fn;
}

/**
 * Swap the chat-create caller. Tests use this instead of `mock.module`,
 * which leaks across files in a shared bun process.
 * @param fn
 */
export function setCreateChat(fn: typeof createChat,): void {
  _createChat = fn;
}

/**
 * Swap the chat-join caller, or with no argument restore the real joiner
 * (tests use this in `afterEach` so a stubbed joiner never leaks across
 * files in a shared bun process).
 * @param fn - replacement for the real chat-join caller
 */
export function setJoinChat(fn: typeof defaultJoinChat = defaultJoinChat,): void {
  _joinChat = fn;
}

/** Keys the shell owns even while an overlay is focused. */
const SHELL_F_KEYS = ["f1", "f2", "f3", "f5", "f6", "f7", "f8",] as const;

/**
 * Fetch the caller's chats, most recently updated first.
 * @param sessionToken - bearer token; omit to run anonymous
 * @returns the chats, or an error message to render in place of the list
 * @throws never — network failures come back on the error arm
 */
export async function loadChats(sessionToken: string | undefined,): Promise<ChatListResult> {
  try {
    const result = await _fetch<ChatListEnvelope>(`${API_BASE}/api/v1/chats`, {
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
      };
    }

    return { ok: true, data: result.data.data ?? [], };
  } catch (error) {
    return { ok: false, error: asError(error,).message, };
  }
}

/** Result of a joinable-chat fetch. */
export type JoinableChatListResult =
  | { ok: true; data: JoinableChatSummary[] }
  | { ok: false; error: string };

/**
 * Fetch joinable chats for the caller.
 * @param sessionToken - bearer token for the request
 * @returns the joinable list, or an error message safe to render
 */
export async function loadJoinableChats(sessionToken: string | undefined,): Promise<JoinableChatListResult> {
  const result = await _fetch<unknown>(`${API_BASE}/api/v1/chats/joinable`, {
    auth: sessionToken ? { sessionToken, } : undefined,
    handle401: false,
  },);

  if (!result.ok) {
    return {
      ok: false,
      error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
    };
  }

  const body = result.data as unknown;
  const data = Array.isArray(body,)
    ? body as JoinableChatSummary[]
    : ((body as { data?: JoinableChatSummary[] })?.data ?? []);

  return { ok: true, data, };
}

/**
 * Join a public/world chat. Uses raw fetch so the server error body is preserved.
 * @param chatId
 * @param sessionToken
 */
async function joinChatRequest(
  chatId: string,
  sessionToken: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    // eslint-disable-next-line no-restricted-syntax -- raw Response preserves the server error body.
    const response = await fetch(`${API_BASE}/api/v1/chats/${encodeURIComponent(chatId,)}/join`, {
      method: "POST",
      headers: {
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}`, } : {}),
      },
      signal: AbortSignal.timeout(30000,),
    },);

    if (response.ok) { return { ok: true, }; }
    let text = "";
    try {
      text = await response.text();
    } catch {
      return { ok: false, error: `HTTP ${response.status}`, };
    }

    const message = jsonParseOr<{ error?: string } | null>(text, null,)?.error;

    return { ok: false, error: message ?? `HTTP ${response.status}`, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** Construction options for {@link ChatPicker}. */
export interface ChatPickerOptions {
  /** Bearer token for the chats call; omit to run anonymous. */
  sessionToken?: string;
  /** Invoked with the selected chat's id. */
  onSelect: (chatId: string,) => void;
  /** Invoked after the overlay hides. */
  onHide?: () => void;
  /** Repaint hook; the shell routes this to the pi-tui renderer. */
  onRequestRender?: () => void;
  /** Terminal row count source (the shell passes `tui.terminal.rows`). */
  getViewportRows?: () => number;
}

/** */
export class ChatPicker implements Component, Focusable {
  focused = false;
  private chats: ChatSummary[] = [];
  private joinable: JoinableChatSummary[] = [];
  private rows: string[] = [];
  /** Bumped on every chat-list load/hide; in-flight responses with older values are stale. */
  private loadSeq = 0;
  /** Same contract as {@link loadSeq} for the template fetch. */
  private templateSeq = 0;
  /** Rendered in place of the list when loading failed. */
  private failure: string | null = null;
  /** True while the chat list request is in flight (blank-flash guard). */
  private loading = false;
  /** Active name/id filter; "" shows every chat. */
  private query = "";
  /** Inline filter prompt; null when the chat list owns the keys. */
  private filterField: ChatInputField | null = null;
  /** Inline open-by-id prompt; null when inactive. */
  private idField: ChatInputField | null = null;
  private mode: ChatPickerMode = "mine";
  private sortMode: ChatSortMode = "recent";
  private previewOpen = false;
  private joining = false;
  private visibleFlag = false;
  private creating = false;
  private prompt: ChatInputField | null = null;
  /** Name committed from the prompt while the template step is open. */
  private pendingName: string | null = null;
  /** Setup templates for the create flow; [] degrades to plain creation. */
  private templates: ChatPickerTemplate[] = [];
  private templateRows: string[] = [];
  private sessionToken: string | undefined;
  private footer = "Enter: bind chat | Esc: close";
  private readonly menu: MenuList;
  private readonly templateMenu: MenuList;
  private readonly onSelect: (chatId: string,) => void;
  private readonly onHide: (() => void) | undefined;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;

  /**
   * @param options - session token, selection callback, repaint hooks
   */
  constructor(options: ChatPickerOptions,) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.onSelect = options.onSelect;
    this.onHide = options.onHide;
    this.requestRender = options.onRequestRender ?? ((): void => {
      /* no host wired: tests read render() directly */
    });

    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: (index,) => {
        if (this.mode === "joinable") {
          const chat = this.visibleJoinable()[index];
          if (chat) { void this.joinAndSelect(chat.chatId,); }
          return;
        }

        const chat = this.visibleChats()[index];
        if (chat) { this.onSelect(chat.id,); }
      },
      vi: true,
    },);

    this.templateMenu = new MenuList({
      rows: () => this.templateRows,
      onSelect: (index,) => {
        const template = this.templates[index];
        const name = this.pendingName;
        this.pendingName = null;
        if (name !== null) { void this.commitCreate(name, template?.id,); }
      },
      vi: true,
    },);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const viewport = Math.max(8, this.getViewportRows(),);
    const bodyHeight = Math.max(1, viewport - 3,); // top/bottom border + footer
    const templateOpen = this.pendingName !== null;
    const preview = templateOpen ? [] : this.previewRows();
    this.menu.setHeight(
      bodyHeight - (this.prompt ? 2 : 0) - (this.filterField ? 2 : 0) - (this.idField ? 2 : 0) - preview.length,
    );

    this.templateMenu.setHeight(Math.max(1, bodyHeight - 2,),);

    const body: string[] = [];
    if (templateOpen) {
      body.push("Select a template:", "", ...this.templateMenu.render(width - 2,),);
    } else if (this.failure) {
      body.push(`{red-fg}${this.failure}{/red-fg}`,);
    } else if (this.loading && this.rows.length === 0) {
      body.push(this.mode === "joinable" ? "Loading joinable chats…" : "Loading chats…",);
    } else if (this.rows.length === 0) {
      body.push(this.emptyMessage(),);
    } else {
      body.push(...this.menu.render(width - 2,),);
    }

    if (preview.length > 0) { body.push(...preview,); }

    if (this.prompt) {
      body.push("", ...this.prompt.render(width - 2,),);
    }

    if (this.filterField) {
      body.push("", ...this.filterField.render(width - 2,),);
    }

    if (this.idField) {
      body.push("", ...this.idField.render(width - 2,),);
    }

    while (body.length < bodyHeight) { body.push("",); }

    const title = this.mode === "joinable" ? "Chats (joinable)" : "Chats";
    const framed = renderFramed({ title, rows: body, width, color: "magenta", },);
    return [...framed, ` ${tagsToAnsi(this.footer,)}`,];
  }

  /**
   * While a prompt is open every key except the shell's toggles belongs to the
   * prompt. Without a prompt the shell's global chain owns Esc/q/Tab and
   * everything else lands in `handleInput`.
   * @param data - raw key data from pi-tui
   * @returns whether this overlay claims the key
   */
  capturesInput(data: string,): boolean {
    if (
      !this.visibleFlag ||
      (!this.prompt && this.pendingName === null && this.filterField === null && this.idField === null)
    ) {
      return false;
    }

    return !isShellKey(data,);
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    const pendingName = this.pendingName;
    if (pendingName !== null) {
      if (matchesKey(data, "escape",)) {
        this.pendingName = null;
        void this.commitCreate(pendingName,);
        return;
      }

      this.templateMenu.handleInput(data,);
      this.requestRender();
      return;
    }

    const prompt = this.prompt;
    if (prompt) {
      if (matchesKey(data, "escape",)) {
        this.cancelCreate();
        return;
      }

      if (matchesKey(data, "enter",)) {
        const value = prompt.getValue();
        this.prompt = null;
        this.enterTemplateStep(value,);
        return;
      }

      prompt.handleInput(data,);
      this.requestRender();
      return;
    }

    if (this.handleFilterInput(data,)) { return; }
    if (this.handleIdInput(data,)) { return; }

    if (data === "/") {
      this.startFilter();
      return;
    }

    if (data === "c") {
      this.startCreate();
      return;
    }

    if (data === "p") {
      void this.togglePin();
      return;
    }

    if (data === "m") {
      this.toggleMode();
      return;
    }

    if (data === "o") {
      this.startOpenById();
      return;
    }

    if (data === "s") {
      this.toggleSort();
      return;
    }

    if (matchesKey(data, "ctrl+p",)) {
      this.togglePreview();
      return;
    }

    this.menu.handleInput(data,);
    this.requestRender();
  }

  /**
   * Keys while the filter prompt is open: Esc clears the filter, Enter keeps
   * it applied, anything else edits it and re-filters as you type.
   * @param data - raw key data from pi-tui
   * @returns whether the filter prompt owned the key
   */
  private handleFilterInput(data: string,): boolean {
    const filter = this.filterField;
    if (!filter) { return false; }
    if (matchesKey(data, "escape",)) {
      this.filterField = null;
      this.query = "";
      this.rebuildRows();
      this.resetFooter();
    } else if (matchesKey(data, "enter",)) {
      this.filterField = null;
      this.resetFooter();
    } else {
      filter.handleInput(data,);
      this.query = filter.getValue();
      this.rebuildRows();
      this.requestRender();
    }

    return true;
  }

  /**
   * Keys while the open-by-id prompt is open.
   * @param data
   * @returns whether the prompt owned the key
   */
  private handleIdInput(data: string,): boolean {
    const field = this.idField;
    if (!field) { return false; }
    if (matchesKey(data, "escape",)) {
      this.idField = null;
      this.resetFooter();
      return true;
    }

    if (matchesKey(data, "enter",)) {
      const value = field.getValue().trim();
      this.idField = null;
      if (value) {
        this.onSelect(value,);
      } else {
        this.resetFooter();
      }

      return true;
    }

    field.handleInput(data,);
    this.requestRender();
    return true;
  }

  /** Chats matching the active filter, in the active sort order. */
  private visibleChats(): ChatSummary[] {
    const query = this.query.trim().toLowerCase();
    const matches = query
      ? this.chats.filter((chat,) => chat.name.toLowerCase().includes(query,) || chat.id.toLowerCase().includes(query,))
      : [...this.chats,];

    return matches.sort(this.sortMode === "name" ? compareName : compareRecent,);
  }

  /** Joinable chats matching the active filter, in the active sort order. */
  private visibleJoinable(): JoinableChatSummary[] {
    const query = this.query.trim().toLowerCase();
    const matches = query
      ? this.joinable.filter((chat,) =>
        chat.chatName.toLowerCase().includes(query,) || chat.chatId.toLowerCase().includes(query,)
      )
      : [...this.joinable,];

    return matches.sort(this.sortMode === "name" ? compareJoinableName : compareJoinableRecent,);
  }

  /** Rebuild the rendered rows from the filtered list and re-clamp the cursor. */
  private rebuildRows(): void {
    if (this.mode === "joinable") {
      this.rows = this.visibleJoinable().map((chat,) => formatJoinableRow(chat,));
    } else {
      this.rows = this.visibleChats().map((chat,) => formatChatRow(chat,));
    }

    this.menu.resetCursor();
  }

  /** Re-arm the list footer unless a prompt/commit owns the status line. */
  private resetFooter(): void {
    if (
      this.pendingName !== null || this.prompt !== null || this.filterField !== null || this.idField !== null ||
      this.creating || this.joining
    ) {
      this.requestRender();
      return;
    }

    const count = this.rows.length;
    const modeKey = this.mode === "joinable" ? "m: mine" : "m: joinable";
    const action = this.mode === "joinable" ? "Enter: join" : "Enter: bind chat";
    this.footer = count > 0
      ? `${count} ${
        this.mode === "joinable" ? "joinable" : "chat(s)"
      } | ${action} | /: filter | s: sort ${this.sortMode} | Ctrl+P: preview | ${modeKey} | o: open id | Esc: close`
      : (this.mode === "joinable" ? "No joinable chats | m: mine | o: open id | Esc: close" : NO_CHATS_MESSAGE);

    this.requestRender();
  }

  /** Open the filter prompt seeded with the applied query. */
  private startFilter(): void {
    this.filterField = new ChatInputField();
    this.filterField.setValue(this.query,);
    this.footer = FILTER_STATUS;
    this.requestRender();
  }

  /** Open the open-by-id prompt. */
  private startOpenById(): void {
    if (this.idField) { return; }
    this.idField = new ChatInputField();
    this.idField.setValue("",);
    this.footer = OPEN_BY_ID_STATUS;
    this.requestRender();
  }

  /** Toggle recent/name ordering and re-clamp the highlight. */
  private toggleSort(): void {
    this.sortMode = this.sortMode === "recent" ? "name" : "recent";
    this.rebuildRows();
    this.resetFooter();
  }

  /** Toggle the highlighted-chat detail pane. */
  private togglePreview(): void {
    this.previewOpen = !this.previewOpen;
    this.requestRender();
  }

  /** Detail rows for the highlighted chat; empty while the pane is closed. */
  private previewRows(): string[] {
    if (!this.previewOpen) { return []; }
    if (this.mode === "joinable") {
      const chat = this.visibleJoinable()[this.menu.getCursor()];
      if (!chat) { return []; }
      return [
        "",
        "{bold}Selected{/bold}",
        ` Name: ${escapeMarkup(chat.chatName,) || "(unnamed)"}`,
        ` Id: ${escapeMarkup(chat.chatId,)}`,
        ` Participants: ${chat.participantCount}`,
        ` Last active: ${chat.lastActiveAt ? escapeMarkup(chat.lastActiveAt,) : "(unknown)"}`,
      ];
    }

    const chat = this.visibleChats()[this.menu.getCursor()];
    if (!chat) { return []; }
    const pinned = chat.is_pinned === "pinned" ? "pinned" : chat.is_pinned === "archived" ? "archived" : "not pinned";
    return [
      "",
      "{bold}Selected{/bold}",
      ` Name: ${escapeMarkup(chat.name,) || "(unnamed)"}`,
      ` Id: ${escapeMarkup(chat.id,)}`,
      ` Type: ${chat.type ? escapeMarkup(chat.type,) : "(none)"}`,
      ` Pinned: ${pinned}`,
      ` Updated: ${chat.updated_at ? escapeMarkup(chat.updated_at,) : "(unknown)"}`,
    ];
  }

  /** Toggle mine/joinable mode and reload. */
  private toggleMode(): void {
    this.mode = this.mode === "mine" ? "joinable" : "mine";
    this.failure = null;
    this.query = "";
    this.filterField = null;
    this.idField = null;
    this.chats = [];
    this.joinable = [];
    this.rows = [];
    this.resetFooter();
    void this.refresh();
  }

  private emptyMessage(): string {
    if (this.query) { return "No matching chats"; }
    if (this.mode === "joinable") { return "No joinable chats"; }
    return this.footer === NO_CHATS_MESSAGE ? NO_CHATS_MESSAGE : "";
  }

  /**
   * Flip the highlighted chat's pinned flag (PUT /api/v1/chats/:id reads
   * `isPinned` as a boolean, src/validation/schemas/chat.ts).
   */
  private async togglePin(): Promise<void> {
    if (this.mode !== "mine") { return; }
    const chat = this.visibleChats()[this.menu.getCursor()];
    if (!chat) { return; }
    const result = await _fetch<unknown>(`${API_BASE}/api/v1/chats/${encodeURIComponent(chat.id,)}`, {
      method: "PUT",
      auth: this.sessionToken ? { sessionToken: this.sessionToken, } : undefined,
      handle401: false,
      body: { isPinned: chat.is_pinned !== "pinned", },
    },);

    if (!this.visibleFlag) { return; }
    if (!result.ok) {
      this.footer = `Pin failed: ${result.status !== undefined ? `HTTP ${result.status}` : result.error.message}`;
      this.requestRender();
      return;
    }

    await this.refresh();
  }

  /**
   * Join a joinable chat then select it.
   * @param chatId
   */
  private async joinAndSelect(chatId: string,): Promise<void> {
    if (this.joining) { return; }
    this.joining = true;
    this.footer = JOINING_STATUS;
    this.requestRender();
    try {
      const result = await _joinChat(chatId, this.sessionToken,);
      if (!this.visibleFlag) { return; }
      if (!result.ok) {
        this.footer = `Join failed: ${result.error}`;
        this.requestRender();
        return;
      }

      this.onSelect(chatId,);
    } finally {
      this.joining = false;
      if (this.visibleFlag && this.footer === JOINING_STATUS) { this.resetFooter(); }
    }
  }
  /** Show the overlay and load the chat list. */
  show(): void {
    this.visibleFlag = true;
    this.requestRender();
    void this.refresh();
    // Blank-flash guard: render a loading row until the first answer lands.
    this.loading = true;
    this.requestRender();
    void this.loadTemplates();
  }

  /** Hide the overlay without touching the bound chat. */
  hide(): void {
    this.visibleFlag = false;
    this.loading = false;
    // Drop any in-flight loader response so it cannot write hidden state.
    this.loadSeq += 1;
    this.templateSeq += 1;
    this.pendingName = null;
    this.idField = null;
    this.joining = false;
    this.cancelCreate();
    this.requestRender();
    this.onHide?.();
  }

  /**
   * Close the picker if it is open. The app calls this from its global
   * Esc/q/Ctrl-C handler so an open overlay swallows the key instead of
   * quitting the process.
   * @returns true when the picker was visible and has now been hidden
   */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /**
   * Fetch the setup templates for the create flow. Failure degrades to
   * plain name-only creation, never blocking the prompt.
   */
  private async loadTemplates(): Promise<void> {
    const seq = ++this.templateSeq;
    try {
      const result = await _fetch<ChatPickerTemplate[]>(`${API_BASE}/api/v1/chat-setup-templates`, {
        auth: this.sessionToken ? { sessionToken: this.sessionToken, } : undefined,
        handle401: false,
      },);

      if (!this.visibleFlag || seq !== this.templateSeq || !result.ok) { return; }
      this.templates = Array.isArray(result.data,) ? result.data : [];
      this.templateRows = this.templates.map((template,) => escapeMarkup(template.name,) || "(unnamed)");
      this.templateMenu.resetCursor();
      this.requestRender();
    } catch {
      /* ignore — creation still works without templates */
    }
  }

  /**
   * Move to the template step after the name prompt commits. Commits
   * plainly when templates never loaded; blank names stay local.
   * @param rawName - the committed name from the prompt
   */
  private enterTemplateStep(rawName: string,): void {
    if (rawName.trim() === "") {
      this.resetFooter();
      return;
    }

    if (this.templates.length === 0) {
      void this.commitCreate(rawName,);
      return;
    }

    this.pendingName = rawName.trim();
    this.footer = CREATE_TEMPLATE_STATUS;
    this.requestRender();
  }

  /**
   * Open the new-chat prompt: an input row rendered inside the overlay.
   * Enter commits, Esc cancels (see {@link capturesInput}).
   */
  startCreate(): void {
    if (this.creating) { return; }
    if (this.mode === "joinable") {
      this.footer = "Switch to mine mode (m) to create a chat";
      this.requestRender();
      return;
    }

    if (!this.prompt) {
      this.prompt = new ChatInputField();
    }

    this.prompt.setValue("",);
    this.footer = CREATE_STATUS;
    this.requestRender();
  }

  /**
   * Drop the prompt.
   *
   * `creating` is deliberately left alone: a commit already in flight must finish
   * on its own answer, which is what re-arms the status line and re-enables `c`.
   */
  cancelCreate(): void {
    if (!this.prompt) { return; }
    this.prompt = null;
    this.resetFooter();
  }

  /**
   * POST the name and bind the new chat.
   *
   * The name is the server's `Name` primitive (src/validation/schemas/chat.ts:32)
   * — 1-255 chars — so a blank line is rejected locally rather than round-tripped
   * into a 400 the user cannot act on.
   * @param name - the typed chat name
   * @param templateId - setup template id; omit for a blank chat
   * @throws never — failures land on the footer
   */
  async commitCreate(name: string, templateId?: string,): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) {
      this.cancelCreate();
      return;
    }

    // One commit at a time: a second Enter while the first is in flight would
    // otherwise create two chats and bind whichever answer landed last.
    if (this.creating) { return; }

    this.creating = true;
    this.prompt = null;
    this.footer = CREATING_STATUS;
    this.requestRender();

    try {
      const result = await _createChat({ name: trimmed, templateId, sessionToken: this.sessionToken, },);

      if (!result.ok) {
        // The prompt is gone by now, so the error lands on the footer — the
        // same place a load failure renders — and `c` still works to retry.
        this.footer = result.error;
        this.requestRender();
        return;
      }

      this.onSelect(result.chatId,);
    } finally {
      this.creating = false;
    }
  }

  /**
   * @returns whether the new-chat prompt is open
   */
  isPromptOpen(): boolean {
    return this.prompt !== null;
  }

  /**
   * @returns whether the template step is open
   */
  isTemplateStepOpen(): boolean {
    return this.pendingName !== null;
  }

  /**
   * @returns whether a create commit is in flight
   */
  isCreating(): boolean {
    return this.creating;
  }

  /**
   * @returns whether the overlay is currently shown
   */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** @returns current picker mode */
  getMode(): ChatPickerMode {
    return this.mode;
  }

  /**
   * Reload chats from the API and re-render the list. Never clears a
   * create flow already in progress.
   */
  async refresh(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.requestRender();
    const mode = this.mode;
    let chats: ChatSummary[] = [];
    let joinable: JoinableChatSummary[] = [];
    let failure: string | null = null;
    if (mode === "joinable") {
      const result = await loadJoinableChats(this.sessionToken,);
      if (result.ok) { joinable = result.data; }
      else { failure = result.error; }
    } else {
      const result = await loadChats(this.sessionToken,);
      if (result.ok) { chats = result.data; }
      else { failure = result.error; }
    }

    if (!this.visibleFlag || seq !== this.loadSeq || mode !== this.mode) { return; }
    this.loading = false;
    if (failure !== null) {
      this.chats = [];
      this.joinable = [];
      this.rows = [];
      this.failure = `Failed to load chats: ${failure}`;
      if (
        this.pendingName === null && this.prompt === null && this.idField === null && !this.creating && !this.joining
      ) {
        this.footer = "Esc: close";
      }

      this.requestRender();

      return;
    }

    this.failure = null;
    this.chats = chats;
    this.joinable = joinable;

    this.rebuildRows();
    this.resetFooter();
  }
}

/** True for keys the shell owns even while an overlay is focused. */
function isShellKey(data: string,): boolean {
  return SHELL_F_KEYS.some((key,) => matchesKey(data, key,)) ||
    matchesKey(data, "ctrl+c",);
}

/** Compact metadata suffix for a mine-mode chat row. */
export function formatChatRow(chat: ChatSummary,): string {
  const name = escapeMarkup(chat.name,) || "(unnamed)";
  const meta: string[] = [];
  if (chat.type) { meta.push(escapeMarkup(chat.type,),); }
  if (chat.updated_at) { meta.push(escapeMarkup(chat.updated_at.slice(0, 10,),),); }
  const metaText = meta.length > 0 ? `  {gray}${meta.join(" · ",)}{/gray}` : "";
  return `${pinnedTag(chat.is_pinned,)}${name}  {gray}(${chat.id.slice(0, 8,)}…){/gray}${metaText}`;
}

/** Compact metadata suffix for a joinable chat row. */
export function formatJoinableRow(chat: JoinableChatSummary,): string {
  const name = escapeMarkup(chat.chatName,) || "(unnamed)";
  const meta: string[] = [];
  if (typeof chat.participantCount === "number") { meta.push(`${chat.participantCount}p`,); }
  if (chat.lastActiveAt) { meta.push(escapeMarkup(chat.lastActiveAt.slice(0, 10,),),); }
  const metaText = meta.length > 0 ? `  {gray}${meta.join(" · ",)}{/gray}` : "";
  return `${name}  {gray}(${chat.chatId.slice(0, 8,)}…){/gray}${metaText}`;
}

/** Code-point string compare: stable across locales, unlike localeCompare. */
function compareText(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Name-ascending order for mine chats, tie-broken by exact name then id. */
function compareName(a: ChatSummary, b: ChatSummary,): number {
  return compareText(a.name.toLowerCase(), b.name.toLowerCase(),) || compareText(a.name, b.name,) ||
    compareText(a.id, b.id,);
}

/** Recent-first order for mine chats; missing timestamps sort last. */
function compareRecent(a: ChatSummary, b: ChatSummary,): number {
  const aDate = a.updated_at ?? "";
  const bDate = b.updated_at ?? "";
  if (aDate !== bDate) {
    if (!aDate) { return 1; }
    if (!bDate) { return -1; }
    return compareText(bDate, aDate,);
  }

  return compareName(a, b,);
}

/** Name-ascending order for joinable chats, tie-broken by id. */
function compareJoinableName(a: JoinableChatSummary, b: JoinableChatSummary,): number {
  return compareText(a.chatName.toLowerCase(), b.chatName.toLowerCase(),) || compareText(a.chatName, b.chatName,) ||
    compareText(a.chatId, b.chatId,);
}

/** Recent-first order for joinable chats; missing timestamps sort last. */
function compareJoinableRecent(a: JoinableChatSummary, b: JoinableChatSummary,): number {
  const aDate = a.lastActiveAt ?? "";
  const bDate = b.lastActiveAt ?? "";
  if (aDate !== bDate) {
    if (!aDate) { return 1; }
    if (!bDate) { return -1; }
    return compareText(bDate, aDate,);
  }

  return compareJoinableName(a, b,);
}
