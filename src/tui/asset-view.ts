// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 475
/**
 * TUI Asset View (pi-tui)
 *
 * Right-sidebar component browsing assets linked to the current chat.
 * Left/Right arrow navigation, Enter attaches the selected asset. The shell
 * routes those keys here while the sidebar is visible and the chat input does
 * not own the keyboard (the same gating the old screen-level keys had).
 * Fetches from GET /api/assets?entity_type=chat&entity_id=...
 */

import { asError, safeFetch, } from "../utils";
import { formatSize, } from "../utils/format-size";
import { symbol, } from "../utils/symbols";
import { tagsToAnsi, } from "./ansi";
import { API_BASE, } from "./chat";
import { renderFramed, } from "./frame";
import { deleteAllGraphics, deleteAllItermImages, previewForProtocol, } from "./image-preview";
import { resolveTerminalImageProtocol, type TerminalImageProtocol, } from "./image-protocol";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, truncateToWidth, visibleWidth, } from "./pi";

let _fetch = safeFetch;

/**
 * Swap the asset-list fetcher. Tests use this instead of `mock.module`.
 * @param fn - replacement for the real `safeFetch`
 */
export function setFetch(fn: typeof safeFetch,): void {
  _fetch = fn;
}

/** Sink for raw terminal bytes; injectable so tests never touch a TTY. */
export type PreviewWriter = (data: string,) => unknown;

let _previewWrite: PreviewWriter = (data: string,) => {
  process.stdout.write(data,);
};

/**
 * Swap the raw-output sink the preview action writes escape sequences to.
 * Tests use this instead of letting escapes reach the real terminal.
 * @param fn - replacement writer
 */
export function setPreviewWriter(fn: PreviewWriter,): void {
  _previewWrite = fn;
}

/** Upper bound on preview payload size (kitty transmissions stay bounded). */
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;

/** Construction options for {@link AssetView}. */
export interface AssetViewOptions {
  /** Bearer token for the assets call; omit to run anonymous. */
  sessionToken?: string;
  /** Repaint hook; the shell routes this to the pi-tui renderer. */
  onRequestRender?: () => void;
  /**
   * Override the resolved terminal image protocol (tests); when omitted the
   * preview action resolves it from the environment at call time.
   */
  imageProtocol?: TerminalImageProtocol;
}

/** */
export interface LinkedAsset {
  id: string;
  filename: string;
  mime_type: string;
  asset_type: string;
  size_bytes: number;
  alt_text: string | null;
  created_at: string;
}

/** Inner width below which labels cost more than they explain. */
const COMPACT_WIDTH = 20;

/**
 * Middle-truncate `name` to `max` cells, keeping the file extension.
 * @param name - file name or MIME string
 * @param max - available cells
 * @returns name unchanged when it fits, else `head…ext`
 */
function fitName(name: string, max: number,): string {
  if (visibleWidth(name,) <= max) { return name; }
  const dot = name.lastIndexOf(".",);
  const ext = dot > 0 ? name.slice(dot,) : "";
  const extWidth = visibleWidth(ext,);
  if (extWidth + 2 > max) { return truncateToWidth(name, max,); }
  return `${truncateToWidth(name.slice(0, dot,), max - extWidth,)}${ext}`;
}

/** Sidebar body rows for the current asset, in blessed-tag form. */
function assetRows(asset: LinkedAsset, index: number, count: number, inner: number,): string[] {
  const sizeStr = formatSize(asset.size_bytes,);

  // Too narrow for `Label: value`: the label would eat the value, so stack
  // bare values instead and let the frame clip what still does not fit.
  if (inner < COMPACT_WIDTH) {
    return [
      `{bold}${index + 1}/${count}{/bold}`,
      escapeMarkup(fitName(asset.filename, inner,),),
      escapeMarkup(fitName(asset.mime_type, inner,),),
      sizeStr,
    ];
  }

  const valueWidth = Math.max(1, inner - 7,);
  const rows = [
    `Asset {bold}${index + 1}{/bold} of {bold}${count}{/bold}`,
    "",
    `{bold}Name:{/bold} ${escapeMarkup(fitName(asset.filename, valueWidth,),)}`,
    `{bold}Type:{/bold} ${escapeMarkup(asset.asset_type,)}`,
    `{bold}MIME:{/bold} ${escapeMarkup(fitName(asset.mime_type, valueWidth,),)}`,
    `{bold}Size:{/bold} ${sizeStr}`,
    `{bold}Added:{/bold} ${asset.created_at.slice(0, 10,)}`,
  ];

  if (asset.alt_text) {
    rows.push(`{bold}Alt:{/bold} ${escapeMarkup(fitName(asset.alt_text, Math.max(1, inner - 5,),),)}`,);
  }

  rows.push("", "{cyan-fg}← → navigate{/cyan-fg}",);
  return rows;
}

/** */
export class AssetView implements Component, Focusable {
  focused = false;
  /** Bordered-frame body rows, or a single info line; recomputed on changes. */
  private info: string | null = null;
  private assets: LinkedAsset[] = [];
  private currentIndex = 0;
  private chatId: string | null = null;
  private loadSeq = 0;
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private readonly imageProtocolOverride: TerminalImageProtocol | undefined;
  private readonly requestRender: () => void;

  /**
   * @param options - bearer token and repaint hook
   */
  constructor(options: AssetViewOptions = {},) {
    // An empty string would ship as a bare `Bearer ` and trip a 401.
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.imageProtocolOverride = options.imageProtocol;
    this.requestRender = options.onRequestRender ?? ((): void => {
      /* no host wired: tests read render() directly */
    });
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    if (!this.visibleFlag) { return []; }
    const rows = this.info !== null
      ? [this.info,]
      : this.assets.length > 0
      ? assetRows(this.assets[this.currentIndex]!, this.currentIndex, this.assets.length, Math.max(0, width - 2,),)
      : ["No assets loaded.",];

    return renderFramed({ title: "Assets", rows, width, color: "yellow", },);
  }

  /**
   * One-line asset summary for widths too narrow to host the framed sidebar;
   * the shell paints it in place of the last body row.
   * @param width - available columns
   * @returns ANSI line without padding; empty while hidden
   */
  renderCompact(width: number,): string {
    if (!this.visibleFlag) { return ""; }
    const asset = this.assets[this.currentIndex];
    const text = asset
      ? `${symbol("cursor",)} ${this.currentIndex + 1}/${this.assets.length} ${asset.filename} ${
        symbol("separator",)
      } ${asset.asset_type} ${symbol("separator",)} ${formatSize(asset.size_bytes,)}`
      : this.info ?? "No assets";

    return truncateToWidth(tagsToAnsi(text,), Math.max(0, width,),);
  }

  /**
   * Left/Right cycle, Enter attaches. Routed by the shell (and reachable
   * directly when the sidebar itself holds focus).
   * @param data - raw key data from pi-tui
   */
  handleInput(data: string,): void {
    if (!this.visibleFlag || this.assets.length === 0) { return; }
    if (data === "\x1b[D" || data === "\x1b[C") {
      const dir = data === "\x1b[D" ? -1 : 1;
      this.currentIndex = (this.currentIndex + dir + this.assets.length) % this.assets.length;
      this.renderCurrent();
    } else if (data === "\r" || data === "\n") {
      const asset = this.assets[this.currentIndex]!;
      void this.attachAsset(asset.id,);
    } else if (data === "p") {
      // Explicit inline preview ("p" is free: globals are F1-F10 and the chat
      // input claims letter keys only while it holds focus).
      void this.previewAsset();
    }
  }

  // ── Rendering ───────────────────────────────────────────────

  /** Drop any info override and repaint the current asset (or the empty line). */
  private renderCurrent(): void {
    this.info = null;
    this.requestRender();
  }

  /**
   * @param msg - one-line message shown instead of the asset rows
   */
  private renderInfo(msg: string,): void {
    this.info = msg;
    this.requestRender();
  }

  // ── Inline preview ──────────────────────────────────────────

  /**
   * Preview the highlighted image asset inline (kitty graphics protocol) or
   * fall back to a one-line path. Failures surface as an info line, never a
   * throw.
   */
  private async previewAsset(): Promise<void> {
    const asset = this.assets[this.currentIndex];
    if (!asset) { return; }

    if (!asset.mime_type.startsWith("image/",)) {
      this.renderInfo(`Preview: ${fitName(asset.filename, 40,)} is not an image.`,);
      return;
    }

    const protocol = this.imageProtocolOverride ?? resolveTerminalImageProtocol().chosen;
    if (!asset.mime_type.includes("png",)) {
      // The encoder emits PNG (f=100) transmissions only; other formats get
      // the text fallback rather than a broken escape.
      this.renderPreviewFallback(asset, protocol,);
      return;
    }

    const bytes = await this.fetchAssetBytes(asset.id,);
    if (bytes === null) { return; } // reason already rendered

    const lines = previewForProtocol(protocol, bytes,);
    if (lines === null) {
      this.renderPreviewFallback(asset, protocol,);
      return;
    }

    if (protocol === "kitty") {
      _previewWrite(deleteAllGraphics(),);
    } else if (protocol === "iterm2") {
      _previewWrite(deleteAllItermImages(),);
    }

    _previewWrite(lines.join("",),);
  }

  /**
   * One-line fallback for terminals that cannot render inline images: point
   * at the raw asset URL instead of injecting escapes into the text stream.
   * @param asset - asset that could not be previewed
   * @param protocol - resolved protocol, named in the message
   */
  private renderPreviewFallback(asset: LinkedAsset, protocol: TerminalImageProtocol,): void {
    this.renderInfo(
      `No ${protocol} preview — ${API_BASE}/api/assets/${encodeURIComponent(asset.id,)}/raw`,
    );
  }

  /**
   * Fetch the raw bytes of an asset (`GET /api/assets/:id/raw`), capped at
   * {@linkcode MAX_PREVIEW_BYTES}. Escape sequences go to the host's raw
   * output channel only — never into the text transcript.
   * @param assetId - asset to download
   * @returns bytes, or `null` when the fetch failed (info line rendered)
   */
  private async fetchAssetBytes(assetId: string,): Promise<Uint8Array | null> {
    const sessionToken = this.sessionToken;
    try {
      const result = await _fetch<Response>(
        `${API_BASE}/api/assets/${encodeURIComponent(assetId,)}/raw`,
        { auth: sessionToken ? { sessionToken, } : undefined, handle401: false, stream: true, },
      );

      if (!result.ok) {
        this.renderInfo(
          result.status !== undefined
            ? `Preview failed (HTTP ${result.status})`
            : `Error: ${result.error.message}`,
        );

        return null;
      }

      const bytes = new Uint8Array(await result.data.arrayBuffer(),);
      if (bytes.length > MAX_PREVIEW_BYTES) {
        this.renderInfo(
          `Preview skipped: ${formatSize(bytes.length,)} exceeds ${formatSize(MAX_PREVIEW_BYTES,)}.`,
        );

        return null;
      }

      return bytes;
    } catch (error) {
      this.renderInfo(`Error: ${asError(error,).message}`,);
      return null;
    }
  }

  // ── Public API ──────────────────────────────────────────────

  /** Show the asset-view sidebar. */
  show(): void {
    this.visibleFlag = true;
    this.requestRender();
  }

  /** Hide the asset-view sidebar. */
  hide(): void {
    this.visibleFlag = false;
    this.requestRender();
  }

  /** Toggle sidebar visibility. */
  toggle(): void {
    if (this.visibleFlag) {
      this.hide();
    } else {
      this.show();
    }
  }

  /** @returns `true` when the sidebar is currently visible. */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /**
   * @param chatId - chat whose assets should be displayed
   */
  setChatId(chatId: string,): void {
    this.chatId = chatId;
    this.currentIndex = 0;
    // Drop the previous chat list synchronously so Enter cannot attach it
    // to this chat while the new load is still in flight.
    this.assets = [];
    this.renderCurrent();
    // loadAssets surfaces failures via renderInfo and never rejects.
    void this.loadAssets();
  }

  /**
   * @returns currently-scoped chat id, or `null` when none.
   */
  getChatId(): string | null {
    return this.chatId;
  }

  /**
   * @returns the currently highlighted asset, or `undefined` when none.
   */
  getCurrentAsset(): LinkedAsset | undefined {
    return this.assets[this.currentIndex];
  }

  /**
   * Link an asset to the active chat (`POST /api/v1/assets/:id/links`).
   *
   * The server's link row is what the chat-scoped sidebar list reads, so an
   * uploaded or generated image becomes a chat attachment this way. Refreshes
   * the list on success; failures surface as an info line, never a throw.
   * @param assetId - asset to attach to the active chat
   * @returns `true` when the link was created
   */
  async attachAsset(assetId: string,): Promise<boolean> {
    if (!this.chatId) {
      this.renderInfo("No active chat.",);
      return false;
    }

    const chatId = this.chatId;
    const sessionToken = this.sessionToken;

    try {
      const result = await _fetch(
        `${API_BASE}/api/v1/assets/${encodeURIComponent(assetId,)}/links`,
        {
          method: "POST",
          auth: sessionToken ? { sessionToken, } : undefined,
          // No `label`: the server writes `label: "generated"` for its own
          // image-gen output (`image-gen-route.ts`) — a manual attach is not
          // a generation, and stamping it as one would corrupt that signal.
          body: { entityType: "chat", entityId: chatId, },
          handle401: false,
        },
      );

      if (this.scopeChanged(chatId, sessionToken,)) { return false; }

      if (!result.ok) {
        this.renderInfo(
          result.status !== undefined
            ? `Attach failed (HTTP ${result.status})`
            : `Error: ${result.error.message}`,
        );

        return false;
      }

      await this.loadAssets();
      this.renderInfo("Attached to this chat.",);
      return true;
    } catch (error) {
      if (this.scopeChanged(chatId, sessionToken,)) { return false; }
      this.renderInfo(`Error: ${asError(error,).message}`,);
      return false;
    }
  }

  /** True when chat/token scope moved on since the caller captured it. */
  private scopeChanged(chatId: string, sessionToken: string | undefined,): boolean {
    return chatId !== this.chatId || sessionToken !== this.sessionToken;
  }

  // ── Data loading ────────────────────────────────────────────

  /** Load assets for the current chat into the sidebar's backing list. */
  async loadAssets(): Promise<void> {
    if (!this.chatId) {
      this.assets = [];
      this.renderInfo("No active chat.",);
      return;
    }

    const chatId = this.chatId;
    const sessionToken = this.sessionToken;
    const seq = ++this.loadSeq;

    try {
      const url = `${API_BASE}/api/v1/assets?entity_type=chat&entity_id=${encodeURIComponent(chatId,)}&pageSize=100`;

      const result = await _fetch<{ data?: LinkedAsset[] }>(url, {
        auth: sessionToken ? { sessionToken, } : undefined,
        handle401: false,
      },);

      if (seq !== this.loadSeq || this.scopeChanged(chatId, sessionToken,)) { return; }

      if (!result.ok) {
        this.renderInfo(
          result.status !== undefined
            ? `Failed to load (HTTP ${result.status})`
            : `Error: ${result.error.message}`,
        );

        return;
      }

      this.assets = result.data.data ?? [];
      this.currentIndex = 0;
      this.renderCurrent();
    } catch (error) {
      if (seq !== this.loadSeq || this.scopeChanged(chatId, sessionToken,)) { return; }
      this.assets = [];
      this.renderInfo(`Error: ${asError(error,).message}`,);
    }
  }
}
