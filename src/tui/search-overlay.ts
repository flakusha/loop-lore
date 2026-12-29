// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Full-screen cross-surface search (F9) over GET /api/v1/search. Queries go
 * verbatim to the server, so its DSL (`field:value`, `surface:...`, ranges)
 * works as-is; the field list from `DSL_FIELDS` is shown as a hint.
 */
import { DSL_FIELDS, } from "../search/dsl";
import { API_BASE, fetchJson, } from "./chat/api";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, } from "./pi";

// size-allow: 270

/** One flattened hit from the four OmniSearchResponse groups. */
export interface SearchHit {
  surface: "chat" | "message" | "asset" | "character";
  title: string;
  detail: string;
  chatId?: string;
  messageId?: string;
  assetId?: string;
  characterId?: string;
}

/** Raw response shape narrowed to the fields this overlay reads. */
export interface OmniSearchPayload {
  query?: string;
  chats?: Array<{ chatId: string; chatName: string; characterName?: string }>;
  messages?: Array<{ messageId: string; chatId: string; snippet: string; chatName?: string }>;
  assets?: Array<{ assetId: string; filename: string; matchScore?: number }>;
  characters?: Array<{ characterId: string; name: string }>;
  notices?: Array<{ code: string; field?: string; surface?: string }>;
}

/** Flatten the four response groups into one selectable list. */
export function flattenSearchHits(payload: OmniSearchPayload,): SearchHit[] {
  return [
    ...(payload.chats ?? []).map((row,) => ({
      surface: "chat" as const,
      title: row.chatName,
      detail: row.characterName ? `character: ${row.characterName}` : row.chatId,
      chatId: row.chatId,
    })),
    ...(payload.messages ?? []).map((row,) => ({
      surface: "message" as const,
      title: row.snippet.replace(/\s+/g, " ",).slice(0, 120,),
      detail: row.chatName ? `chat: ${row.chatName}` : `chat: ${row.chatId}`,
      chatId: row.chatId,
      messageId: row.messageId,
    })),
    ...(payload.assets ?? []).map((row,) => ({
      surface: "asset" as const,
      title: row.filename,
      detail: `asset: ${row.assetId}`,
      assetId: row.assetId,
    })),
    ...(payload.characters ?? []).map((row,) => ({
      surface: "character" as const,
      title: row.name,
      detail: `character: ${row.characterId}`,
      characterId: row.characterId,
    })),
  ];
}

/** Construction options for {@link SearchOverlay}. */
export interface SearchOverlayOptions {
  sessionToken: string | undefined;
  onOpenHit?: (hit: SearchHit,) => void;
  onRequestRender?: () => void;
}

/** DSL field hint, derived from the canonical registry (no duplicated list). */
export const SEARCH_DSL_HINT = Object.keys(DSL_FIELDS,).slice(0, 12,).join(", ",);

/** Full-screen search overlay; Enter runs the query, `o` opens a hit. */
export class SearchOverlay implements Component, Focusable {
  focused = false;
  query = "";
  hits: SearchHit[] = [];
  selected = 0;
  status = "";
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private readonly onOpenHit?: (hit: SearchHit,) => void;
  private readonly requestRender: () => void;

  /** @param options - token and optional hit-open / repaint hooks */
  constructor(options: SearchOverlayOptions,) {
    this.sessionToken = options.sessionToken;
    this.onOpenHit = options.onOpenHit;
    this.requestRender = options.onRequestRender ?? ((): undefined => undefined);
  }

  /** Update the session token after sign-in / sign-out. */
  setSessionToken(token?: string,): void {
    this.sessionToken = token;
  }

  /** True while the overlay owns text input, so shell `q` never quits. */
  isEditing(): boolean {
    return this.visibleFlag;
  }

  /** @returns whether the overlay is shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Open the overlay with the previous query intact. */
  show(): void {
    this.visibleFlag = true;
    this.status = "";
    this.requestRender();
  }

  /** Close the overlay. */
  hide(): void {
    this.visibleFlag = false;
    this.requestRender();
  }

  /** @returns true when the overlay was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** Run the current query against GET /api/v1/search. */
  async search(): Promise<void> {
    const q = this.query.trim();
    if (!q) {
      this.hits = [];
      this.status = "Enter a search term (field:value DSL supported).";
      this.requestRender();
      return;
    }

    this.status = "Searching...";
    this.requestRender();
    const result = await fetchJson<OmniSearchPayload>(
      `${API_BASE}/api/v1/search?q=${encodeURIComponent(q,)}&limit=20`,
      { auth: this.sessionToken ? { sessionToken: this.sessionToken, } : undefined, handle401: false, },
    );

    if (!result.ok) {
      this.status = result.status !== undefined
        ? `Search failed (HTTP ${result.status})`
        : `Search failed: ${result.error.message}`;

      this.hits = [];
      this.requestRender();
      return;
    }

    this.hits = flattenSearchHits(result.data,);
    this.lastQuery = q;
    this.selected = 0;
    const notices = result.data.notices ?? [];
    this.status = `${this.hits.length} result(s)${
      notices.length > 0 ? ` · ${notices.map((n,) => n.code).join(", ",)}` : ""
    }`;

    this.requestRender();
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (matchesKey(data, "enter",)) {
      if (this.hits.length > 0 && this.query.trim() === this.lastQuery) {
        this.openSelected();
      } else {
        void this.search();
      }

      this.requestRender();
      return;
    }

    if (matchesKey(data, "up",)) {
      this.selected = Math.max(0, this.selected - 1,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "down",)) {
      this.selected = Math.min(Math.max(0, this.hits.length - 1,), this.selected + 1,);
      this.requestRender();
      return;
    }

    if (data === "o") {
      this.openSelected();
      this.requestRender();
      return;
    }

    if (matchesKey(data, "backspace",) || matchesKey(data, "delete",)) {
      this.query = this.query.slice(0, -1,);
      this.requestRender();
      return;
    }

    if (data.length === 1 && data >= " " && data !== "\x7f" && this.query.length < 500) {
      this.query += data;
      this.requestRender();
    }
  }

  /** Remember the query that produced the current result page. */
  private lastQuery = "";

  /** Open the highlighted hit through the host callback. */
  private openSelected(): void {
    const hit = this.hits[this.selected];
    if (hit && this.onOpenHit) { this.onOpenHit(hit,); }
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    const rows: string[] = [
      `{bold}Query:{/bold} ${escapeMarkup(this.query || "(type a query, Enter to search)",)}`,
      `{gray-fg}DSL: ${escapeMarkup(SEARCH_DSL_HINT,)}{/gray-fg}`,
      "",
      ...this.hits.slice(0, 30,).map((hit, index,) => {
        const marker = index === this.selected ? ">" : " ";
        return `${marker}${index + 1}. [${hit.surface}] ${escapeMarkup(hit.title,)} — ${escapeMarkup(hit.detail,)}`;
      },),
      "",
      `{gray-fg}${
        escapeMarkup(this.status || "Enter: search | o: open hit | Up/Down: select | Esc: close",)
      }{/gray-fg}`,
    ];

    return renderFramed({ title: "Search", rows, width: Math.max(24, width,), color: "cyan", },);
  }
}
