// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Claim-solo overlay: convert the bootstrap solo/demo account into a normal
 * credentialed account. Local-only server gate; no secrets printed.
 */
import { claimSoloAccount, } from "./account-api";
import { tagsToAnsi, } from "./ansi";
import { renderFramed, } from "./frame";
import { LOCAL_SERVER_STARTING, } from "./local-server";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, PiInput, } from "./pi";

/** Construction options for {@link ClaimSoloOverlay}. */
export interface ClaimSoloOverlayOptions {
  onRequestRender?: () => void;
  getViewportRows?: () => number;
  onClaimed?: () => void;
  /** Resolves when the bounded local-server boot settles. */
  whenServerReady?: () => Promise<unknown>;
}

/** Keys the global shell owns even while fields are focused. */
const SHELL_KEYS = ["f1", "f2", "f3", "f5", "f6", "f7", "f8",] as const;

const noop = (): undefined => undefined;
const HINT = "Tab: switch field | Enter: claim | Esc: close";

export class ClaimSoloOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;
  private field: "user" | "pass" = "user";
  private status = HINT;
  private submitting = false;
  private readonly username = new PiInput();
  private readonly password = new PiInput();
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;
  private readonly onClaimed: (() => void) | undefined;
  private readonly whenServerReady: () => Promise<unknown>;

  constructor(options: ClaimSoloOverlayOptions = {},) {
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.onClaimed = options.onClaimed;
    this.whenServerReady = options.whenServerReady ?? (async (): Promise<void> => undefined);
    this.username.prompt = "user: ";
    this.password.prompt = "pass: ";
    this.password.mask = true;
    this.username.focused = true;
  }

  isTyping(): boolean {
    return this.visibleFlag;
  }

  capturesInput(data: string,): boolean {
    return this.visibleFlag && !SHELL_KEYS.some((key,) => matchesKey(data, key,)) &&
      !matchesKey(data, "escape",) && !matchesKey(data, "ctrl+c",);
  }

  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    const body: string[] = [
      "Convert the local solo/demo account into a normal account.",
      "Local-only; existing solo sessions and user API keys are revoked.",
      "",
      ...this.username.render(Math.max(8, width - 2,),),
      ...this.password.render(Math.max(8, width - 2,),),
      "",
    ];

    while (body.length < bodyHeight) { body.push("",); }
    return [
      ...renderFramed({ title: "Claim solo account", rows: body, width, },),
      ` ${tagsToAnsi(this.status,)}`,
    ];
  }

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

  show(): void {
    this.visibleFlag = true;
    this.status = HINT;
    this.requestRender();
  }

  hide(): void {
    this.visibleFlag = false;
    this.password.setValue("",);
    this.requestRender();
  }

  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  isVisible(): boolean {
    return this.visibleFlag;
  }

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
      this.status = "Claiming solo account…";
      this.requestRender();
      const result = await claimSoloAccount({ username, password, },);
      this.password.setValue("",);
      if (!result.ok) {
        this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg}`;
        this.requestRender();
        return;
      }

      this.status = `{green-fg}Claimed ${
        escapeMarkup(result.data.username,)
      }. Sign in with the new password.{/green-fg}`;

      this.onClaimed?.();
      this.requestRender();
    } finally {
      this.submitting = false;
    }
  }
}
