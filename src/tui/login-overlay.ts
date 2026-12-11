// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Sign-in overlay: two fields (username + masked secret), a POST /auth/login,
 * then /auth/me to confirm the account. The JWT never enters a rendered row or
 * a status line — it goes straight to the shared session-token store.
 */

import { clearSessionToken, writeSessionToken, } from "../auth/session-token";
import { loadMe, login, } from "./account-api";
import { tagsToAnsi, } from "./ansi";
import { renderFramed, } from "./frame";
import { LOCAL_SERVER_STARTING, } from "./local-server";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, PiInput, } from "./pi";

/** Construction options for {@link LoginOverlay}. */
export interface LoginOverlayOptions {
  onRequestRender?: () => void;
  getViewportRows?: () => number;
  /** Called after a successful sign-in so the host can close the overlay. */
  onSignedIn?: () => void;
  /** Token persistence seam; defaults to the shared session-token module. */
  persistToken?: (token?: string,) => void;
  /** Host callback after the token changes (status line, other overlays). */
  onSessionTokenChange?: (token?: string,) => void;
  /** Resolves when the bounded local-server boot settles. */
  whenServerReady?: () => Promise<unknown>;
}

/** Keys the global shell owns even while the sign-in fields are focused. */
const SHELL_KEYS = ["f1", "f2", "f3", "f5", "f6", "f7", "f8",] as const;

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

const HINT = "Tab: switch field | Enter: sign in | Esc: close";

/** Full-screen sign-in form. */
export class LoginOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;

  private field: "user" | "pass" = "user";

  private status = HINT;

  private submitting = false;

  private readonly username = new PiInput();

  private readonly password = new PiInput();

  private readonly requestRender: () => void;

  private readonly getViewportRows: () => number;

  private readonly onSignedIn: (() => void) | undefined;

  private readonly persistToken: (token?: string,) => void;
  private readonly whenServerReady: () => Promise<unknown>;

  /** @param options - session token, repaint hooks and token callbacks */
  constructor(options: LoginOverlayOptions = {},) {
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.onSignedIn = options.onSignedIn;
    this.onSessionTokenChange = options.onSessionTokenChange;
    this.whenServerReady = options.whenServerReady ?? (async (): Promise<void> => undefined);
    this.persistToken = options.persistToken ?? ((token,) => {
      if (token === undefined) { clearSessionToken(); }
      else { writeSessionToken(token,); }
    });

    this.username.prompt = "user: ";
    this.password.prompt = "pass: ";
    this.password.mask = true;
    this.username.focused = true;
  }

  /** @returns true while the form owns the keyboard */
  isTyping(): boolean {
    return this.visibleFlag;
  }

  /**
   * The form reserves printable keys (including `q`) and its own Enter/Tab.
   * Esc/Ctrl+C and the shell's F keys stay with the global dismiss/toggle
   * chain.
   * @param data - raw key data
   */
  capturesInput(data: string,): boolean {
    return this.visibleFlag && !SHELL_KEYS.some((key,) => matchesKey(data, key,)) &&
      !matchesKey(data, "escape",) && !matchesKey(data, "ctrl+c",);
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    const body: string[] = [
      "Sign in to keep this session across restarts.",
      "",
      ...this.username.render(Math.max(8, width - 2,),),
      ...this.password.render(Math.max(8, width - 2,),),
      "",
    ];

    while (body.length < bodyHeight) { body.push("",); }
    return [
      ...renderFramed({ title: "Sign in", rows: body, width, },),
      ` ${tagsToAnsi(this.status,)}`,
    ];
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (matchesKey(data, "tab",)) {
      this.field = this.field === "user" ? "pass" : "user";
      this.username.focused = this.field === "user";
      this.password.focused = this.field === "pass";
      this.requestRender();
      return;
    }

    if (matchesKey(data, "enter",)) {
      if (this.submitting) { return; }
      void this.submit();
      return;
    }

    const input = this.field === "user" ? this.username : this.password;
    input.handleInput(data,);
    this.requestRender();
  }

  /** Show the empty form. */
  show(): void {
    this.visibleFlag = true;
    this.status = HINT;
    this.requestRender();
  }

  /** Hide the form and drop the in-memory secret. */
  hide(): void {
    this.visibleFlag = false;
    this.password.setValue("",);
    this.requestRender();
  }

  /** @returns true when the form was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** @returns whether the form is currently shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** POST credentials, verify /auth/me, then persist the cookie token. */
  private async submit(): Promise<void> {
    const username = this.username.getValue().trim();
    const password = this.password.getValue();
    if (!username || !password) {
      this.status = "{red-fg}Username and password are required{/red-fg}";
      this.requestRender();
      return;
    }

    this.submitting = true;
    try {
      this.status = LOCAL_SERVER_STARTING;
      this.requestRender();
      await this.whenServerReady();
      this.status = "Signing in…";
      this.requestRender();
      const result = await login({ username, password, },);
      this.password.setValue("",); // never keep the secret in memory after submit
      if (!result.ok) {
        this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg}`;
        this.requestRender();
        return;
      }

      const token = result.data.token;
      this.status = "Verifying account…";
      this.requestRender();
      const me = await loadMe(token,);
      if (!me.ok) {
        this.status = `{red-fg}Account check failed: ${escapeMarkup(me.error,)}{/red-fg}`;
        this.requestRender();
        return;
      }

      // Never persist or broadcast an unverified token.
      this.persistToken(token,);
      this.onSessionTokenChange?.(token,);
      this.status = `{green-fg}Signed in as ${escapeMarkup(me.data.display_name || me.data.username,)}{/green-fg}`;
      this.onSignedIn?.();
      this.requestRender();
    } finally {
      this.submitting = false;
    }
  }

  private readonly onSessionTokenChange: ((token?: string,) => void) | undefined;
}
