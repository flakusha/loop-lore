// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 348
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

/** Per-surface totals from DSL-mode responses. */
export interface SearchSurfaceNumbers {
  chats: number;
  messages: number;
  assets: number;
  characters: number;
}

/** Per-surface pagination flags from DSL-mode responses. */
export interface SearchSurfaceFlags {
  chats: boolean;
  messages: boolean;
  assets: boolean;
  characters: boolean;
}

/** Raw response shape narrowed to the fields this overlay reads. */
export interface OmniSearchPayload {
  query?: string;
  chats?: Array<{ chatId: string; chatName: string; characterName?: string }>;
  messages?: Array<{ messageId: string; chatId: string; snippet: string; chatName?: string }>;
  assets?: Array<{ assetId: string; filename: string; matchScore?: number }>;
  characters?: Array<{ characterId: string; name: string }>;
  notices?: Array<{ code: string; field?: string; surface?: string }>;
  counts?: SearchSurfaceNumbers;
  hasMore?: SearchSurfaceFlags;
  degraded?: string[];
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

const SEARCH_LIMIT = 20;
const VIEWPORT_ROWS = 30;
const SURFACES = ["chats", "messages", "assets", "characters",] as const;

function surfaceRowCounts(payload: OmniSearchPayload,): SearchSurfaceNumbers {
  return {
    chats: payload.chats?.length ?? 0,
    messages: payload.messages?.length ?? 0,
    assets: payload.assets?.length ?? 0,
    characters: payload.characters?.length ?? 0,
  };
}

function hitKey(hit: SearchHit,): string {
  switch (hit.surface) {
    case "chat":
      return `chat:${hit.chatId ?? hit.title}`;
    case "message":
      return `message:${hit.messageId ?? `${hit.chatId}:${hit.title}`}`;
    case "asset":
      return `asset:${hit.assetId ?? hit.title}`;
    case "character":
      return `character:${hit.characterId ?? hit.title}`;
  }

  return `${hit.surface}:${hit.title}`;
}

/** Full-screen search overlay; Enter runs the query, `o` opens a hit. */
export class SearchOverlay implements Component, Focusable {
  focused = false;
  query = "";
  cursor = 0;
  hits: SearchHit[] = [];
  selected = 0;
  status = "";
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private readonly onOpenHit?: (hit: SearchHit,) => void;
  private readonly requestRender: () => void;
  private lastQuery = "";
  private counts: SearchSurfaceNumbers | undefined;
  private hasMore: SearchSurfaceFlags | undefined;
  private offsets: SearchSurfaceNumbers = { chats: 0, messages: 0, assets: 0, characters: 0, };
  private noticeCodes: string[] = [];
  private loadingMore = false;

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
    this.cursor = this.query.length;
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
      this.counts = undefined;
      this.hasMore = undefined;
      this.noticeCodes = [];
      this.status = "Enter a search term (field:value DSL supported).";
      this.requestRender();
      return;
    }

    this.status = "Searching...";
    this.loadingMore = false;
    this.requestRender();
    const result = await fetchJson<OmniSearchPayload>(
      `${API_BASE}/api/v1/search?q=${encodeURIComponent(q,)}&limit=${SEARCH_LIMIT}`,
      { auth: this.sessionToken ? { sessionToken: this.sessionToken, } : undefined, handle401: false, },
    );

    if (!result.ok) {
      this.status = result.status !== undefined
        ? `Search failed (HTTP ${result.status})`
        : `Search failed: ${result.error.message}`;

      this.hits = [];
      this.counts = undefined;
      this.hasMore = undefined;
      this.noticeCodes = [];
      this.requestRender();
      return;
    }

    const payload = result.data;
    this.hits = flattenSearchHits(payload,);
    this.lastQuery = q;
    this.selected = 0;
    this.counts = payload.counts;
    this.hasMore = payload.hasMore;
    this.offsets = surfaceRowCounts(payload,);
    this.noticeCodes = (payload.notices ?? []).map((notice,) => notice.code);
    this.updateStatus();
    this.requestRender();
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (matchesKey(data, "pageDown",)) {
      if (!this.loadingMore && this.hasMore && Object.values(this.hasMore,).some(Boolean,)) {
        void this.loadMore();
      }

      return;
    }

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

    this.editQuery(data,);
  }

  /** Fetch the next per-surface page and merge new hits. */
  private async loadMore(): Promise<void> {
    if (this.loadingMore || !this.lastQuery) { return; }
    if (!this.hasMore || !Object.values(this.hasMore,).some(Boolean,)) { return; }
    this.loadingMore = true;
    const offsets = this.offsets;
    const params = [
      `q=${encodeURIComponent(this.lastQuery,)}`,
      `limit=${SEARCH_LIMIT}`,
      `offsetChats=${offsets.chats}`,
      `offsetMessages=${offsets.messages}`,
      `offsetAssets=${offsets.assets}`,
      `offsetCharacters=${offsets.characters}`,
    ].join("&",);

    const result = await fetchJson<OmniSearchPayload>(
      `${API_BASE}/api/v1/search?${params}`,
      { auth: this.sessionToken ? { sessionToken: this.sessionToken, } : undefined, handle401: false, },
    );

    this.loadingMore = false;
    if (!result.ok) {
      this.status = result.status !== undefined
        ? `Show more failed (HTTP ${result.status})`
        : `Show more failed: ${result.error.message}`;

      this.requestRender();
      return;
    }

    const payload = result.data;
    const seen = new Set(this.hits.map((hit,) => hitKey(hit,)),);
    for (const hit of flattenSearchHits(payload,)) {
      const key = hitKey(hit,);
      if (seen.has(key,)) { continue; }
      seen.add(key,);
      this.hits.push(hit,);
    }

    const added = surfaceRowCounts(payload,);
    for (const surface of SURFACES) { this.offsets[surface] += added[surface]; }
    if (payload.counts) { this.counts = payload.counts; }
    this.hasMore = payload.hasMore;
    for (const notice of payload.notices ?? []) {
      if (!this.noticeCodes.includes(notice.code,)) { this.noticeCodes.push(notice.code,); }
    }

    this.selected = Math.min(this.selected, Math.max(0, this.hits.length - 1,),);
    this.updateStatus();
    this.requestRender();
  }

  /** Apply one editing key at the query cursor. */
  private editQuery(data: string,): void {
    const length = this.query.length;
    const at = Math.max(0, Math.min(this.cursor, length,),);
    if (matchesKey(data, "left",)) {
      this.cursor = Math.max(0, at - 1,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "right",)) {
      this.cursor = Math.min(length, at + 1,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "home",)) {
      this.cursor = 0;
      this.requestRender();
      return;
    }

    if (matchesKey(data, "end",)) {
      this.cursor = length;
      this.requestRender();
      return;
    }

    if (matchesKey(data, "ctrl+u",)) {
      this.query = this.query.slice(at,);
      this.cursor = 0;
      this.requestRender();
      return;
    }

    if (matchesKey(data, "backspace",)) {
      if (at > 0) {
        this.query = this.query.slice(0, at - 1,) + this.query.slice(at,);
        this.cursor = at - 1;
      }

      this.requestRender();
      return;
    }

    if (matchesKey(data, "delete",)) {
      if (at < length) { this.query = this.query.slice(0, at,) + this.query.slice(at + 1,); }
      this.cursor = Math.min(at, this.query.length,);
      this.requestRender();
      return;
    }

    if (data.length === 1 && data >= " " && data !== "\x7f" && length < 500) {
      this.query = this.query.slice(0, at,) + data + this.query.slice(at,);
      this.cursor = at + 1;
      this.requestRender();
    }
  }

  /** Rebuild the status line from counts, pagination and notices. */
  private updateStatus(): void {
    const parts = [`${this.hits.length} result(s)`,];
    if (this.counts) {
      parts.push(
        `chats ${this.counts.chats} · messages ${this.counts.messages} · assets ${this.counts.assets} · characters ${this.counts.characters}`,
      );
    }

    if (this.hasMore && Object.values(this.hasMore,).some(Boolean,)) { parts.push("+ more (PageDown)",); }
    if (this.noticeCodes.length > 0) { parts.push(this.noticeCodes.join(", ",),); }
    this.status = parts.join(" · ",);
  }

  /** Open the highlighted hit through the host callback. */
  private openSelected(): void {
    const hit = this.hits[this.selected];
    if (hit && this.onOpenHit) { this.onOpenHit(hit,); }
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    const total = this.hits.length;
    const start = Math.max(
      0,
      Math.min(this.selected - Math.floor(VIEWPORT_ROWS / 2,), total - VIEWPORT_ROWS,),
    );

    const visible = this.hits.slice(start, start + VIEWPORT_ROWS,);
    const rows: string[] = [
      `{bold}Query:{/bold} ${escapeMarkup(this.query || "(type a query, Enter to search)",)}`,
      `{gray-fg}DSL: ${escapeMarkup(SEARCH_DSL_HINT,)}{/gray-fg}`,
      "",
      ...visible.map((hit, offset,) => {
        const index = start + offset;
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
