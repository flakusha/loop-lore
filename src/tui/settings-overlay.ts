// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 280

/**
 * F7 settings menu: account state from /auth/me plus one-key entry points to
 * sign-in, BYOK keys, the configuration page, the read-only admin dashboard,
 * models/roles (F6) and a refresh. The MenuList keeps the highlighted row;
 * letter keys work while it is focused because the global router passes
 * unclaimed letters through. The configuration page is an embedded view that
 * returns to this menu on c and closes with the overlay.
 */

import { clearSessionToken, readSessionToken, } from "../auth/session-token";
import { loadMe, logout, } from "./account-api";
import { tagsToAnsi, } from "./ansi";
import { ConfigOverlay, } from "./config-overlay";
import { DiagnosticsOverlay, type TuiDiagnosticsSnapshot, } from "./diagnostics-overlay";
import { renderFramed, } from "./frame";
import { LOCAL_SERVER_STARTING, } from "./local-server";
import { escapeMarkup, } from "./markup";
import { MenuList, } from "./menu";
import { type Component, type Focusable, matchesKey, } from "./pi";

/** Keys the global shell owns even while the config value editor is focused. */
const SHELL_KEYS = ["f1", "f2", "f3", "f5", "f6", "f7", "f8",] as const;

/** Construction options for {@link SettingsOverlay}. */
export interface SettingsOverlayOptions {
  sessionToken?: string;
  onRequestRender?: () => void;
  getViewportRows?: () => number;
  onSignIn: () => void;
  onKeys: () => void;
  onAdmin: () => void;
  onModels: () => void;
  onClaimSolo: () => void;
  onRefresh: () => void;
  /** Token clearing seam; defaults to the shared session-token module. */
  clearToken?: () => void;
  /** Reads the token after clearing; config fallback detection for tests. */
  readToken?: () => string | undefined;
  /** Host callback after logout (status line, other overlays). */
  onSessionTokenChange?: (token?: string,) => void;
  /** Resolves when the bounded local-server boot settles. */
  whenServerReady?: () => Promise<unknown>;
  /** Local diagnostics snapshot (no server calls, no secrets). */
  getDiagnostics?: () => TuiDiagnosticsSnapshot;
  /** Forwarded to the embedded config page after a successful PATCH. */
  onConfigApplied?: (key: string, value: unknown,) => void;
}

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** Full-screen settings menu. */
export class SettingsOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;
  /** Generation counters: stale captures after hide/reopen (`openSeq`) or a newer load (`loadSeq`) must not write. */
  private openSeq = 0;
  private loadSeq = 0;
  private sessionToken: string | undefined;
  private rows: string[] = [];
  private account = "Not signed in — i: sign in";
  private status = "Enter: select | i/c/o/b/a/m/u/r: actions | Esc: close";
  private actions: (() => void)[] = [];
  private readonly menu: MenuList;
  private readonly config: ConfigOverlay;
  private readonly diagnostics: DiagnosticsOverlay;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;
  private readonly handlers: Pick<
    SettingsOverlayOptions,
    "onSignIn" | "onKeys" | "onAdmin" | "onModels" | "onClaimSolo" | "onRefresh"
  >;
  private readonly clearToken: () => void;
  private readonly readToken: () => string | undefined;
  private readonly onSessionTokenChange: (() => void) | undefined;
  private readonly whenServerReady: () => Promise<unknown>;

  /** @param options - menu handlers and repaint hooks */
  constructor(options: SettingsOverlayOptions,) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.handlers = options;
    this.clearToken = options.clearToken ?? ((): void => clearSessionToken());
    this.readToken = options.readToken ?? readSessionToken;
    this.onSessionTokenChange = options.onSessionTokenChange;
    this.whenServerReady = options.whenServerReady ?? (async (): Promise<void> => undefined);
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: (index,) => this.actions[index]?.(),
      vi: true,
    },);

    this.config = new ConfigOverlay({
      sessionToken: this.sessionToken,
      requestRender: this.requestRender,
      getViewportRows: this.getViewportRows,
      onConfigApplied: options.onConfigApplied,
    },);

    this.diagnostics = new DiagnosticsOverlay({
      getSnapshot: options.getDiagnostics ?? ((): TuiDiagnosticsSnapshot => ({
        tuiLogPath: "n/a",
        tuiLogExists: false,
        apiBase: "n/a",
        serverState: "unknown",
        configStatus: "unknown",
        authModeEnvSet: false,
        runModeDev: false,
        configFiles: [],
        runtime: "n/a",
        platform: "n/a",
      })),
      getViewportRows: this.getViewportRows,
    },);

    this.buildRows();
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
    this.config.setSessionToken(token,);
  }

  /** @returns true while the config editor or its `/` filter owns the keyboard. */
  isTyping(): boolean {
    return this.config.isOpen() && (this.config.isEditing() || this.config.isFiltering());
  }

  /** @param data - raw key data from pi-tui */
  capturesInput(data: string,): boolean {
    if (!this.isTyping()) { return false; }
    if (matchesKey(data, "ctrl+c",)) { return false; }
    return !SHELL_KEYS.some((key,) => matchesKey(data, key,));
  }

  /** @param width */
  render(width: number,): readonly string[] {
    if (this.config.isOpen()) { return this.config.render(width,); }
    if (this.diagnostics.isOpen()) { return this.diagnostics.render(width,); }
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    this.menu.setHeight(bodyHeight,);
    const body = [`{bold}Account:{/bold} ${escapeMarkup(this.account,)}`, "", ...this.menu.render(width - 2,),];
    while (body.length < bodyHeight) { body.push("",); }
    return [
      ...renderFramed({ title: "Settings", rows: body, width, },),
      ` ${tagsToAnsi(this.status,)}`,
    ];
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }
    if (this.config.isOpen()) {
      if (!this.config.isEditing() && !this.config.isFiltering() && data === "c") {
        this.config.close();
        this.buildRows();
        this.requestRender();
        return;
      }

      if (this.config.isEditing() && SHELL_KEYS.some((key,) => matchesKey(data, key,))) { return; }
      this.config.handleInput(data,);
      this.requestRender();
      return;
    }

    if (this.diagnostics.isOpen()) {
      if (data === "c" || data === "d") {
        this.diagnostics.close();
        this.requestRender();
        return;
      }

      return;
    }

    if (data === "c") {
      this.config.open();
      this.requestRender();
      return;
    }

    if (data === "d") {
      this.diagnostics.open();
      this.requestRender();
      return;
    }

    if (data === "i") {
      this.handlers.onSignIn();
      return;
    }

    if (data === "o" && this.sessionToken) {
      void this.signOut();
      return;
    }

    if (data === "b") {
      this.handlers.onKeys();
      return;
    }

    if (data === "a") {
      this.handlers.onAdmin();
      return;
    }

    if (data === "m") {
      this.handlers.onModels();
      return;
    }

    if (data === "u") {
      this.handlers.onClaimSolo();
      return;
    }

    if (data === "r") {
      this.handlers.onRefresh();
      return;
    }

    this.menu.handleInput(data,);
    this.requestRender();
  }

  /** Show the menu and refresh account state. */
  show(): void {
    this.visibleFlag = true;
    this.openSeq += 1;
    this.menu.resetCursor();
    void this.refresh();
  }

  /** Hide the menu and any embedded config/diagnostics view. */
  hide(): void {
    this.visibleFlag = false;
    this.openSeq += 1;
    this.loadSeq += 1;
    this.config.close();
    this.diagnostics.close();
    this.requestRender();
  }

  /** @returns true when the menu was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** @returns whether the menu is currently shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Fetch /auth/me so the sign-in/out row reflects the stored token. */
  async refresh(): Promise<void> {
    const open = this.openSeq;
    const seq = ++this.loadSeq;
    this.account = LOCAL_SERVER_STARTING;
    this.status = LOCAL_SERVER_STARTING;
    this.buildRows();
    this.requestRender();
    await this.whenServerReady();
    if (!this.visibleFlag || open !== this.openSeq || seq !== this.loadSeq) { return; }
    const result = await loadMe(this.sessionToken,);
    if (!this.visibleFlag || open !== this.openSeq || seq !== this.loadSeq) { return; }
    this.account = result.ok
      ? `Signed in as ${result.data.display_name || result.data.username} (${result.data.role})`
      : "Not signed in — i: sign in";

    this.status = result.ok ? "o: sign out | Enter: select | Esc: close" : "i: sign in | Enter: select | Esc: close";
    this.buildRows();
    this.requestRender();
  }

  /** Revoke the server session first; only then clear the local token. */
  private async signOut(): Promise<void> {
    const open = this.openSeq;
    const result = await logout(this.sessionToken,);
    if (!result.ok) {
      if (this.visibleFlag && open === this.openSeq) {
        this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg}`;
        this.requestRender();
      }

      return;
    }

    // The server already revoked the session: clear locally and notify even if hidden.
    this.sessionToken = undefined;
    this.clearToken();
    this.onSessionTokenChange?.();
    if (!this.visibleFlag || open !== this.openSeq) { return; } // never touch rows while hidden/reopened
    await this.refresh();
    if (!this.visibleFlag || open !== this.openSeq) { return; }
    // The state file is gone, but a stale [tui].sessionToken still resolves.
    this.status = this.readToken()
      ? "Signed out — remove [tui].sessionToken from config to stay signed out"
      : "Signed out";

    this.requestRender();
  }

  /** Keep menu rows and their Enter actions in lockstep. */
  private buildRows(): void {
    const signedIn = this.account.startsWith("Signed in",);
    this.actions = [
      signedIn
        ? () => {
          void this.signOut();
        }
        : () => this.handlers.onSignIn(),
      () => this.handlers.onKeys(),
      () => {
        this.config.open();
        this.requestRender();
      },
      () => {
        this.diagnostics.open();
        this.requestRender();
      },
      () => this.handlers.onAdmin(),
      () => this.handlers.onModels(),
      () => this.handlers.onClaimSolo(),
      () => this.handlers.onRefresh(),
    ];

    this.rows = [
      `${signedIn ? "o: Sign out" : "i: Sign in"}`,
      "b: BYOK provider keys",
      "c: Configuration",
      "d: Diagnostics / logs",
      "a: Admin dashboard (read-only)",
      "m: Models & roles (F6)",
      "u: Claim solo account (local bootstrap)",
      "r: Refresh",
    ];
  }
}
