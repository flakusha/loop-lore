// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * BYOK provider keys: list, add, delete. The server never returns a stored key,
 * so rows only show provider + timestamps; the add form's secret input is
 * masked and cleared after every submit. No secret reaches the status line.
 */

import {
  addUserKey,
  deleteUserKey,
  listUserKeys,
  type StoredKey,
} from "./account-api";
import { tagsToAnsi, } from "./ansi";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { MenuList, } from "./menu";
import { type Component, type Focusable, matchesKey, PiInput, } from "./pi";

/** Construction options for {@link UserKeysOverlay}. */
export interface UserKeysOverlayOptions {
  sessionToken?: string;
  onRequestRender?: () => void;
  getViewportRows?: () => number;
}

const SHELL_KEYS = ["f1", "f2", "f3", "f5", "f6", "f7", "f8",] as const;
const HINT = "a: add | d: delete | r: refresh | Enter: pick | Esc: close";
const FORM_HINT = "Tab: switch field | Enter: save | Esc: cancel";

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** Full-screen read/add/delete view for the caller's encrypted provider keys. */
export class UserKeysOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private keys: StoredKey[] = [];
  private rows: string[] = [];
  private failure: string | null = null;
  private status = HINT;
  private addOpen = false;
  private field: "provider" | "key" = "provider";
  private readonly provider = new PiInput();
  private readonly apiKey = new PiInput();
  private readonly menu: MenuList;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;

  /** @param options - session token and repaint hooks */
  constructor(options: UserKeysOverlayOptions = {},) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.provider.prompt = "provider: ";
    this.apiKey.prompt = "api key: ";
    this.apiKey.mask = true;
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: () => undefined,
      vi: true,
    },);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @returns true while the add form owns the keyboard */
  isTyping(): boolean {
    return this.visibleFlag && this.addOpen;
  }

  /** @param data - raw key data */
  capturesInput(data: string,): boolean {
    return this.visibleFlag && this.addOpen && !SHELL_KEYS.some((key,) => matchesKey(data, key,)) &&
      !matchesKey(data, "ctrl+c",);
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    this.menu.setHeight(Math.max(1, bodyHeight - (this.addOpen ? 4 : 0),),);

    const body: string[] = [];
    if (this.failure) { body.push(`{red-fg}${this.failure}{/red-fg}`,); }
    else if (this.rows.length === 0) { body.push("No stored keys",); }
    else { body.push(...this.menu.render(width - 2,),); }

    if (this.addOpen) {
      body.push(
        "",
        ...this.provider.render(Math.max(8, width - 2,),),
        ...this.apiKey.render(Math.max(8, width - 2,),),
      );
    }

    while (body.length < bodyHeight) { body.push("",); }

    return [
      ...renderFramed({ title: "Provider keys", rows: body, width, },),
      ` ${tagsToAnsi(this.status,)}`,
    ];
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (this.addOpen) {
      if (matchesKey(data, "escape",)) {
        this.cancelAdd();
        return;
      }

      if (matchesKey(data, "tab",)) {
        this.field = this.field === "provider" ? "key" : "provider";
        this.provider.focused = this.field === "provider";
        this.apiKey.focused = this.field === "key";
        this.requestRender();
        return;
      }

      if (matchesKey(data, "enter",)) {
        void this.save();
        return;
      }

      const input = this.field === "provider" ? this.provider : this.apiKey;
      input.handleInput(data,);
      this.requestRender();
      return;
    }

    if (data === "a") {
      this.startAdd();
      return;
    }

    if (data === "d") {
      void this.remove();
      return;
    }

    if (data === "r") {
      void this.refresh();
      return;
    }

    this.menu.handleInput(data,);
    this.requestRender();
  }

  /** Show the overlay and load the caller's key list. */
  show(): void {
    this.visibleFlag = true;
    this.addOpen = false;
    void this.refresh();
  }

  /** Hide the overlay, dropping any in-progress secret. */
  hide(): void {
    this.visibleFlag = false;
    this.cancelAdd();
    this.requestRender();
  }

  /** @returns true when the overlay was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** @returns whether the overlay is currently shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Load keys from the server. */
  async refresh(): Promise<void> {
    const result = await listUserKeys(this.sessionToken,);
    if (!result.ok) {
      this.rows = [];
      this.keys = [];
      this.failure = result.error;
      this.status = HINT;
    } else {
      this.keys = result.data;
      this.rows = this.keys.map((key,) =>
        `${escapeMarkup(key.provider_name,)}  ${escapeMarkup(key.created_at ?? "",)}`
      );

      this.failure = null;
      this.menu.resetCursor();
      this.status = `${this.keys.length} keys | ${HINT}`;
    }

    this.requestRender();
  }

  /** Open the add form with empty fields. */
  private startAdd(): void {
    this.addOpen = true;
    this.field = "provider";
    this.provider.setValue("",);
    this.apiKey.setValue("",);
    this.provider.focused = true;
    this.apiKey.focused = false;
    this.status = FORM_HINT;
    this.requestRender();
  }

  /** Close the add form without keeping the secret. */
  private cancelAdd(): void {
    this.addOpen = false;
    this.apiKey.setValue("",);
    this.status = HINT;
    this.requestRender();
  }

  /** POST the masked key, then reload the list. */
  private async save(): Promise<void> {
    const provider = this.provider.getValue().trim();
    const apiKey = this.apiKey.getValue();
    if (!provider || !apiKey) {
      this.status = "{red-fg}Provider and key are required{/red-fg} | " + HINT;
      this.requestRender();
      return;
    }

    const result = await addUserKey({ provider, apiKey, sessionToken: this.sessionToken, },);
    this.apiKey.setValue("",);
    this.addOpen = false;
    if (result.ok) {
      await this.refresh();
      this.status = `Saved ${escapeMarkup(provider,)} | ${HINT}`;
    } else {
      this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg} | ${HINT}`;
    }

    this.requestRender();
  }

  /** DELETE the highlighted provider's key. */
  private async remove(): Promise<void> {
    const provider = this.keys[this.menu.getCursor()]?.provider_name;
    if (!provider) { return; }
    const result = await deleteUserKey({ provider, sessionToken: this.sessionToken, },);
    if (result.ok) {
      await this.refresh();
      this.status = `Deleted ${escapeMarkup(provider,)} | ${HINT}`;
    } else {
      this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg} | ${HINT}`;
    }

    this.requestRender();
  }
}
