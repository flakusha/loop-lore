// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// size-allow: 330
// Single cohesive overlay class (list + add form + delete); the stale-response
// guards add the lines past the default budget.

/**
 * BYOK provider keys: list, add, delete. The server never returns a stored key,
 * so rows only show provider + timestamps; the add form's secret input is
 * masked and cleared after every submit. No secret reaches the status line.
 */

import {
  addUserKey,
  deleteUserKey,
  listUserKeyProviders,
  listUserKeys,
  type StoredKey,
} from "./account-api";
import { tagsToAnsi, } from "./ansi";
import { renderFramed, } from "./frame";
import { tuiT, } from "./i18n";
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
const HINT = tuiT("tui.userKeysHint",);
const FORM_HINT = "Tab: switch field | Enter: save | Esc: cancel";

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** Full-screen read/add/delete view for the caller's encrypted provider keys. */
export class UserKeysOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private keys: StoredKey[] = [];
  /** Bumped on every load/hide; in-flight responses with older values are stale. */
  private loadSeq = 0;
  /** Bumped on hide; mutation continuations with older values are stale. */
  private openSeq = 0;
  private providers: string[] = [];
  private providerFailure: string | null = null;
  private selectedProvider = "";
  private rows: string[] = [];
  private failure: string | null = null;
  /** True while the key list request is in flight (blank-flash guard). */
  private loading = false;
  private status = HINT;
  private addOpen = false;
  private pendingDeleteProvider: string | null = null;
  private field: "provider" | "key" = "provider";
  private readonly apiKey = new PiInput();
  private readonly menu: MenuList;
  private readonly providerMenu: MenuList;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;

  /** @param options - session token and repaint hooks */
  constructor(options: UserKeysOverlayOptions = {},) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.apiKey.prompt = "api key: ";
    this.apiKey.mask = true;
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: () => undefined,
      vi: true,
      filterable: true,
    },);

    this.providerMenu = new MenuList({
      rows: () => this.providers.map((name,) => escapeMarkup(name,)),
      onSelect: (index,) => this.selectProvider(index,),
      vi: true,
    },);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @returns true while the add form or the `/` filter owns the keyboard */
  isTyping(): boolean {
    return this.visibleFlag && (this.addOpen || this.menu.isFiltering());
  }

  /**
   * Claim the add-form keys, or only the delete-confirm keys while armed, so
   * Esc cancels the prompt instead of hitting the shell's dismiss chain.
   * @param data - raw key data
   * @returns whether this overlay claims the key
   */
  capturesInput(data: string,): boolean {
    if (!this.visibleFlag) { return false; }
    if (this.addOpen) {
      return !SHELL_KEYS.some((key,) => matchesKey(data, key,)) && !matchesKey(data, "ctrl+c",);
    }

    if (this.pendingDeleteProvider !== null) {
      return matchesKey(data, "escape",) || matchesKey(data, "enter",) || data === "y" || data === "n";
    }

    if (this.menu.isFiltering()) {
      return !SHELL_KEYS.some((key,) => matchesKey(data, key,)) && !matchesKey(data, "ctrl+c",);
    }

    return false;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    this.menu.setHeight(Math.max(1, bodyHeight - (this.addOpen ? 4 : 0),),);
    this.providerMenu.setHeight(Math.max(1, bodyHeight - 4,),);

    const body: string[] = [];
    if (this.failure) { body.push(`{red-fg}${escapeMarkup(this.failure,)}{/red-fg}`,); }
    else if (this.loading && this.rows.length === 0) { body.push("Loading keys…",); }
    else if (this.rows.length === 0) { body.push("No stored keys",); }
    else { body.push(...this.menu.render(width - 2,),); }

    if (this.addOpen) {
      body.push("",);
      if (this.providerFailure) {
        body.push(`{red-fg}${escapeMarkup(this.providerFailure,)}{/red-fg}`,);
      } else if (this.providers.length === 0) {
        body.push("No providers configured",);
      } else {
        body.push(...this.providerMenu.render(Math.max(8, width - 2,),),);
      }

      body.push(...this.apiKey.render(Math.max(8, width - 2,),),);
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
        this.providerMenu.focused = this.field === "provider";
        this.apiKey.focused = this.field === "key";
        this.requestRender();
        return;
      }

      if (matchesKey(data, "enter",)) {
        if (this.field === "provider") { this.selectProvider(this.providerMenu.getCursor(),); }
        else { void this.save(); }

        return;
      }

      if (this.field === "provider") { this.providerMenu.handleInput(data,); }
      else { this.apiKey.handleInput(data,); }

      this.requestRender();
      return;
    }

    if (this.pendingDeleteProvider !== null) {
      if (data === "y" || matchesKey(data, "enter",)) {
        void this.confirmDelete();
        return;
      }

      if (data === "n" || matchesKey(data, "escape",)) {
        this.cancelPendingDelete();
        return;
      }

      return;
    }

    if (this.menu.isFiltering()) {
      this.menu.handleInput(data,);
      this.requestRender();
      return;
    }

    if (data === "a") {
      this.startAdd();
      return;
    }

    if (data === "d") {
      this.armDelete();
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
    this.pendingDeleteProvider = null;
    void this.refresh();
  }

  /** Hide the overlay, dropping any in-progress secret. */
  hide(): void {
    this.visibleFlag = false;
    this.loading = false;
    this.pendingDeleteProvider = null;
    // Drop any in-flight loader/mutation continuation so it cannot write
    // hidden state.
    this.loadSeq += 1;
    this.openSeq += 1;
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
    this.pendingDeleteProvider = null;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.requestRender();
    const keys = await listUserKeys(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.loadSeq) { return; }
    this.loading = false;
    const providers = await listUserKeyProviders(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.loadSeq) { return; }

    if (!keys.ok) {
      this.rows = [];
      this.keys = [];
      this.failure = keys.error;
      this.status = HINT;
    } else {
      this.keys = keys.data;
      this.rows = this.keys.map((key,) =>
        `${escapeMarkup(key.provider_name,)}  ${escapeMarkup(key.created_at ?? "",)}`
      );

      this.failure = null;
      this.menu.resetCursor();
      this.status = `${this.keys.length} keys | ${HINT}`;
    }

    if (!providers.ok) {
      this.providers = [];
      this.providerFailure = providers.error;
    } else {
      this.providers = providers.data;
      this.providerFailure = null;
    }

    this.providerMenu.resetCursor();

    this.requestRender();
  }

  /** Open the add form with empty fields. */
  private startAdd(): void {
    this.pendingDeleteProvider = null;
    this.addOpen = true;
    this.field = "provider";
    this.selectedProvider = "";
    this.apiKey.setValue("",);
    this.providerMenu.resetCursor();
    this.providerMenu.focused = true;
    this.apiKey.focused = false;
    this.status = FORM_HINT;
    this.requestRender();
  }

  /** Close the add form without keeping the secret. */
  private cancelAdd(): void {
    this.addOpen = false;
    this.selectedProvider = "";
    this.apiKey.setValue("",);
    this.status = HINT;
    this.requestRender();
  }

  /** @param index - highlighted provider row */
  private selectProvider(index: number,): void {
    const provider = this.providers[index];
    if (!provider) { return; }
    this.selectedProvider = provider;
    this.field = "key";
    this.providerMenu.focused = false;
    this.apiKey.focused = true;
    this.requestRender();
  }

  /** Arm delete confirmation for the highlighted key. */
  private armDelete(): void {
    const provider = this.keys[this.menu.getCursor()]?.provider_name;
    if (!provider) { return; }
    this.pendingDeleteProvider = provider;
    this.status = `Delete key for ${escapeMarkup(provider,)}? y: confirm | n/Esc: cancel`;
    this.requestRender();
  }

  /** Cancel a pending delete confirmation. */
  private cancelPendingDelete(): void {
    if (this.pendingDeleteProvider === null) { return; }
    this.pendingDeleteProvider = null;
    this.status = `${this.keys.length} keys | ${HINT}`;
    this.requestRender();
  }

  /** Delete the armed provider key exactly once. */
  private async confirmDelete(): Promise<void> {
    const provider = this.pendingDeleteProvider;
    if (!provider) { return; }
    this.pendingDeleteProvider = null;
    await this.remove(provider,);
  }

  /** POST the masked key, then reload the list. */
  private async save(): Promise<void> {
    const openSeq = this.openSeq;
    const provider = this.selectedProvider;
    const apiKey = this.apiKey.getValue();
    if (!provider || !this.providers.includes(provider,) || !apiKey) {
      this.status = "{red-fg}Provider and key are required{/red-fg} | " + HINT;
      this.requestRender();
      return;
    }

    const result = await addUserKey({ provider, apiKey, sessionToken: this.sessionToken, },);
    if (!this.visibleFlag || openSeq !== this.openSeq) { return; }
    this.apiKey.setValue("",);
    this.addOpen = false;
    this.selectedProvider = "";
    if (result.ok) {
      await this.refresh();
      if (!this.visibleFlag || openSeq !== this.openSeq) { return; }
      this.status = `Saved ${escapeMarkup(provider,)} | ${HINT}`;
    } else {
      const hint = result.status === 400 ? ` | check F7 → Models for configured names` : "";
      this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg}${hint} | ${HINT}`;
    }

    this.requestRender();
  }

  /** DELETE the armed provider's key. */
  private async remove(provider: string,): Promise<void> {
    const openSeq = this.openSeq;
    if (!provider) { return; }
    const result = await deleteUserKey({ provider, sessionToken: this.sessionToken, },);
    if (!this.visibleFlag || openSeq !== this.openSeq) { return; }
    if (result.ok) {
      await this.refresh();
      if (!this.visibleFlag || openSeq !== this.openSeq) { return; }
      this.status = `Deleted ${escapeMarkup(provider,)} | ${HINT}`;
    } else {
      this.status = `{red-fg}${escapeMarkup(result.error,)}{/red-fg} | ${HINT}`;
    }

    this.requestRender();
  }
}
