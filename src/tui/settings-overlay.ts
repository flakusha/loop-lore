// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 545
// Cohesive F7 settings menu/overlay flow; its menu state and key handling stay together.

/**
 * F7 settings menu: account state from /auth/me plus one-key entry points to
 * sign-in, BYOK keys, the configuration page, the read-only admin dashboard,
 * models/roles (F6) and a refresh. The MenuList keeps the highlighted row;
 * letter keys work while it is focused because the global router passes
 * unclaimed letters through. The configuration page is an embedded view that
 * returns to this menu on c and closes with the overlay.
 */

import { clearSessionToken, readSessionToken, } from "../auth/session-token";
import {
  type AuthFactor,
  changeEmailConfirm,
  changeEmailRequest,
  changePassword,
  confirmTotp,
  deleteAuthFactor,
  disableTotp,
  enrollTotp,
  listAuthFactors,
  loadMe,
  logout,
  requestPasswordReset,
  resetPassword,
} from "./account-api";
import { tagsToAnsi, } from "./ansi";
import { ConfigOverlay, } from "./config-overlay";
import { DiagnosticsOverlay, type TuiDiagnosticsSnapshot, } from "./diagnostics-overlay";
import { renderFramed, } from "./frame";
import { LOCAL_SERVER_STARTING, } from "./local-server";
import { escapeMarkup, } from "./markup";
import { MenuList, } from "./menu";
import { type Component, type Focusable, matchesKey, PiInput, } from "./pi";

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
  private factors: AuthFactor[] = [];
  /** One-shot secrets (TOTP secret/recovery codes): body lines only, Esc/hide clears. */
  private notice: string[] = [];
  private prompt: { onSubmit: (value: string,) => void } | null = null;
  private readonly promptInput = new PiInput();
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
    return this.prompt !== null ||
      (this.config.isOpen() && (this.config.isEditing() || this.config.isFiltering()));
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
    const body = [
      `{bold}Account:{/bold} ${escapeMarkup(this.account,)}`,
      "",
      ...this.notice.map((line,) => escapeMarkup(line,)),
      ...(this.prompt ? this.promptInput.render(Math.max(8, width - 2,),) : []),
      ...(this.notice.length || this.prompt ? ["",] : []),
      ...this.menu.render(width - 2,),
    ];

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

    if (this.prompt) {
      if (matchesKey(data, "escape",)) {
        this.cancelPrompt();
        this.requestRender();
        return;
      }

      if (matchesKey(data, "enter",)) {
        const value = this.promptInput.getValue();
        const onSubmit = this.prompt.onSubmit;
        this.prompt = null;
        this.promptInput.setValue("",);
        this.promptInput.focused = false;
        onSubmit(value,);
        this.requestRender();
        return;
      }

      this.promptInput.handleInput(data,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "escape",) && this.notice.length) {
      this.notice = [];
      this.requestRender();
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

    if (data === "p") {
      this.startChangePassword();
      return;
    }

    if (data === "t") {
      void this.startEnrollTotp();
      return;
    }

    if (data === "e") {
      this.startDisableTotp();
      return;
    }

    if (data === "f") {
      this.startForgotPassword();
      return;
    }

    if (data === "g") {
      this.startResetPassword();
      return;
    }

    if (data === "n") {
      this.startChangeEmail();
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
    this.cancelPrompt();
    this.notice = [];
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

    this.factors = [];
    if (result.ok) {
      const factors = await listAuthFactors(this.sessionToken,);
      if (!this.visibleFlag || open !== this.openSeq || seq !== this.loadSeq) { return; }
      if (factors.ok) { this.factors = factors.data; }
    }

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

  private cancelPrompt(): void {
    this.prompt = null;
    this.promptInput.setValue("",);
    this.promptInput.focused = false;
  }

  // eslint-disable-next-line local/options-object-params -- internal 3-arg prompt shorthand
  private startPrompt(label: string, mask: boolean, onSubmit: (value: string,) => void,): void {
    this.notice = [];
    this.promptInput.prompt = label;
    this.promptInput.mask = mask;
    this.promptInput.setValue("",);
    this.promptInput.focused = true;
    this.prompt = { onSubmit, };
    this.requestRender();
  }

  private setStatusError(error: string,): void {
    this.status = `{red-fg}${escapeMarkup(error,)}{/red-fg}`;
    this.requestRender();
  }

  private requireSession(): boolean {
    if (this.sessionToken) { return true; }
    this.setStatusError("Sign in required",);
    return false;
  }

  private async reloadFactors(): Promise<void> {
    const result = await listAuthFactors(this.sessionToken,);
    if (result.ok) { this.factors = result.data; }
    this.buildRows();
    this.requestRender();
  }

  private startChangePassword(): void {
    if (!this.requireSession()) { return; }
    this.startPrompt("Current password: ", true, (current,) => {
      this.startPrompt("New password: ", true, (next,) => {
        void (async (): Promise<void> => {
          const result = await changePassword({
            sessionToken: this.sessionToken,
            currentPassword: current,
            newPassword: next,
          },);

          this.status = result.ok
            ? "Password changed — other sessions revoked"
            : `{red-fg}${escapeMarkup(result.error,)}{/red-fg}`;

          this.requestRender();
        })();
      },);
    },);
  }

  private async startEnrollTotp(): Promise<void> {
    if (!this.requireSession()) { return; }
    const result = await enrollTotp(this.sessionToken,);
    if (!result.ok) {
      this.setStatusError(result.error,);
      return;
    }

    const { factorId, secret, otpauthUri, } = result.data;
    this.notice = [
      `TOTP secret (save now): ${secret}`,
      `otpauth: ${otpauthUri}`,
      "Then enter a code from your authenticator:",
    ];

    this.startPrompt("TOTP code: ", false, (code,) => {
      void (async (): Promise<void> => {
        const confirmed = await confirmTotp({ sessionToken: this.sessionToken, factorId, code, },);
        if (!confirmed.ok) {
          this.notice = [];
          this.setStatusError(confirmed.error,);
          return;
        }

        this.notice = ["Recovery codes (save now, shown once):", ...confirmed.data.recoveryCodes,];
        this.status = "TOTP enabled — Esc clears recovery codes";
        this.requestRender();
        await this.reloadFactors();
      })();
    },);

    // startPrompt clears notice; restore the one-time secret lines above the prompt.
    this.notice = [
      `TOTP secret (save now): ${secret}`,
      `otpauth: ${otpauthUri}`,
      "Then enter a code from your authenticator:",
    ];

    this.requestRender();
  }

  private startDisableTotp(): void {
    if (!this.requireSession()) { return; }
    const factor = this.factors.find((item,) => item.kind.includes("totp",));
    if (!factor) {
      this.setStatusError("No TOTP factor enrolled",);
      return;
    }

    this.startPrompt("TOTP code to disable: ", false, (code,) => {
      this.startPrompt("Confirm disable (y): ", false, (answer,) => {
        if (answer.trim().toLowerCase() !== "y") {
          this.status = "Disable cancelled";
          this.requestRender();
          return;
        }

        void (async (): Promise<void> => {
          const result = await disableTotp({ sessionToken: this.sessionToken, factorId: factor.factorId, code, },);
          if (!result.ok) {
            this.setStatusError(result.error,);
            return;
          }

          this.status = "TOTP disabled";
          await this.reloadFactors();
        })();
      },);
    },);
  }

  private startDeleteFactor(factor: AuthFactor,): void {
    if (!this.requireSession()) { return; }
    this.startPrompt(`Type delete to remove ${factor.kind}: `, false, (answer,) => {
      if (answer.trim().toLowerCase() !== "delete") {
        this.status = "Delete cancelled";
        this.requestRender();
        return;
      }

      void (async (): Promise<void> => {
        const result = await deleteAuthFactor({ sessionToken: this.sessionToken, factorId: factor.factorId, },);
        if (!result.ok) {
          this.setStatusError(result.error,);
          return;
        }

        this.status = "Factor deleted";
        await this.reloadFactors();
      })();
    },);
  }

  private startForgotPassword(): void {
    this.startPrompt("Email for reset link (reset revokes ALL sessions): ", false, (email,) => {
      void (async (): Promise<void> => {
        const result = await requestPasswordReset(email.trim(),);
        this.status = result.ok
          ? "Reset email requested if the account exists"
          : `{red-fg}${escapeMarkup(result.error,)}{/red-fg}`;

        this.requestRender();
      })();
    },);
  }

  private startResetPassword(): void {
    this.startPrompt("Reset token (reset revokes ALL sessions): ", true, (token,) => {
      this.startPrompt("New password: ", true, (next,) => {
        void (async (): Promise<void> => {
          const result = await resetPassword({ token: token.trim(), newPassword: next, },);
          this.status = result.ok
            ? "Password reset — sign in again on all devices"
            : `{red-fg}${escapeMarkup(result.error,)}{/red-fg}`;

          this.requestRender();
        })();
      },);
    },);
  }

  private startChangeEmail(): void {
    if (!this.requireSession()) { return; }
    this.startPrompt("New recovery email: ", false, (email,) => {
      void (async (): Promise<void> => {
        const requested = await changeEmailRequest({ sessionToken: this.sessionToken, newEmail: email.trim(), },);
        if (!requested.ok) {
          this.setStatusError(requested.error,);
          return;
        }

        this.startPrompt("Confirmation token (sent to the new recovery email): ", true, (token,) => {
          void (async (): Promise<void> => {
            const confirmed = await changeEmailConfirm({ sessionToken: this.sessionToken, token: token.trim(), },);
            this.status = confirmed.ok
              ? "Recovery email changed"
              : `{red-fg}${escapeMarkup(confirmed.error,)}{/red-fg}`;

            this.requestRender();
          })();
        },);
      })();
    },);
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
      () => this.startChangePassword(),
      () => {
        void this.startEnrollTotp();
      },
      () => this.startDisableTotp(),
      () => this.startForgotPassword(),
      () => this.startResetPassword(),
      () => this.startChangeEmail(),
      ...this.factors.map((factor,) => () => this.startDeleteFactor(factor,)),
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
      "p: Change password (other sessions revoked)",
      "t: Enroll TOTP authenticator",
      "e: Disable TOTP authenticator",
      "f: Forgot password (email reset request)",
      "g: Reset password with token (ALL sessions revoked)",
      "n: Change recovery email",
      ...this.factors.map((factor,) =>
        `Factor: ${factor.kind}${factor.target ? ` ${factor.target}` : ""} — ${
          factor.verifiedAt ? "verified" : "unverified"
        } (Enter: delete)`
      ),
    ];
  }
}
