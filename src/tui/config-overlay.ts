// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Config menu view embedded in the F7 settings overlay: reads the
 * role-filtered catalog from GET /api/v1/config-menu, PATCHes one edited key
 * at a time and re-reads after every accepted write so the TUI never shows
 * unsaved state. Server validation errors are rendered verbatim.
 */

import type { ConfigMenuField, ConfigMenuSection, } from "../config/sections/menu";
import { tagsToAnsi, } from "./ansi";
import {
  coerceValue,
  editText,
  formatValue,
  loadConfigMenu,
  patchConfigMenuValue,
} from "./config-overlay-api";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { MenuList, } from "./menu";
import { matchesKey, PiInput, } from "./pi";
/** Construction options for {@link ConfigOverlay}. */
export interface ConfigOverlayOptions {
  sessionToken?: string;
  requestRender?: () => void;
  getViewportRows?: () => number;
  /** Fired once after a successful PATCH, before the catalog re-read. */
  onConfigApplied?: (key: string, value: unknown,) => void;
}

interface ConfigEntry {
  section: ConfigMenuSection;
  field: ConfigMenuField;
}

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** Embedded configuration page for F7 settings. */
export class ConfigOverlay {
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private role: "admin" | "user" = "user";
  private sections: ConfigMenuSection[] = [];
  private entries: ConfigEntry[] = [];
  private rows: string[] = [];
  private failure: string | null = null;
  private saveError: string | null = null;
  private loading = false;
  private saving = false;
  private editing: { field: ConfigMenuField; input: PiInput } | null = null;
  private openSeq = 0;
  private loadSeq = 0;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;
  private readonly onConfigApplied: ((key: string, value: unknown,) => void) | undefined;

  /** @param options - session token and repaint hooks */
  constructor(options: ConfigOverlayOptions = {},) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.requestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.onConfigApplied = options.onConfigApplied;
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: (index,) => this.beginEdit(index,),
      vi: true,
      filterable: true,
    },);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @returns whether the config page is showing */
  isOpen(): boolean {
    return this.visibleFlag;
  }

  /** @returns whether a value editor currently owns the keyboard */
  isEditing(): boolean {
    return this.editing !== null;
  }

  /** @returns whether the config list is in `/` filter mode */
  isFiltering(): boolean {
    return this.menu.isFiltering();
  }

  /** @returns current config list filter query */
  getFilter(): string {
    return this.menu.getFilter();
  }

  /** Show the page and load the catalog. */
  open(): void {
    this.openSeq += 1;
    this.visibleFlag = true;
    this.editing = null;
    this.saveError = null;
    this.failure = null;
    this.saving = false;
    this.sections = [];
    this.entries = [];
    this.rows = [];
    this.menu.resetCursor();
    void this.refresh();
  }

  /** Hide the page and drop any in-flight or editing state. */
  close(): void {
    this.openSeq += 1;
    this.loadSeq += 1;
    this.visibleFlag = false;
    this.editing = null;
    this.saveError = null;
    this.failure = null;
    this.loading = false;
    this.saving = false;
    this.sections = [];
    this.entries = [];
    this.rows = [];
    this.menu.resetCursor();
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }
    if (this.editing !== null) {
      if (matchesKey(data, "escape",)) {
        this.editing = null;
        this.saveError = null;
        this.requestRender();
        return;
      }

      if (matchesKey(data, "enter",)) {
        void this.saveEdit();
        return;
      }

      this.editing.input.handleInput(data,);
      this.requestRender();
      return;
    }

    if (!this.menu.isFiltering() && data === "r") {
      void this.refresh();
      return;
    }

    this.menu.handleInput(data,);
    this.requestRender();
  }

  /**
   * Read the catalog from the server; optionally keep the cursor row.
   * @param preserveCursor - row index to reselect after a write
   */
  async refresh(preserveCursor?: number,): Promise<void> {
    if (!this.visibleFlag) { return; }
    const open = this.openSeq;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.requestRender();
    const result = await loadConfigMenu(this.sessionToken,);
    if (!this.visibleFlag || open !== this.openSeq || seq !== this.loadSeq) { return; }
    this.loading = false;
    if (!result.ok) {
      this.failure = result.error;
      this.sections = [];
      this.entries = [];
      this.rows = [];
      this.menu.resetCursor();
      this.requestRender();
      return;
    }

    this.failure = null;
    this.role = result.data.role;
    this.sections = Array.isArray(result.data.sections,) ? result.data.sections : [];
    this.buildRows();
    if (preserveCursor === undefined) { this.menu.resetCursor(); }
    else { this.menu.setCursor(preserveCursor,); }

    this.requestRender();
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    const extras: string[] = [];
    if (this.editing !== null) { extras.push(...this.editing.input.render(Math.max(8, width - 2,),),); }
    if (this.saveError !== null) { extras.push(`{red-fg}${escapeMarkup(this.saveError,)}{/red-fg}`,); }
    if (this.saving) { extras.push(`{gray-fg}Saving…{/gray-fg}`,); }
    this.menu.setHeight(Math.max(1, bodyHeight - extras.length,),);

    const body: string[] = [...extras,];
    if (this.rows.length > 0) { body.push(...this.menu.render(Math.max(8, width - 2,),),); }
    else if (this.failure !== null) { body.push(`{red-fg}${escapeMarkup(this.failure,)}{/red-fg}`,); }
    else if (this.loading) { body.push("Loading configuration…",); }
    else { body.push("No configuration entries",); }

    while (body.length < bodyHeight) { body.push("",); }
    const title = this.role === "admin" ? "Configuration" : "Preferences";
    const hint = this.editing !== null ? "Enter: save | Esc: cancel" : "Enter: edit | r: refresh | c: back";
    return [
      ...renderFramed({ title, rows: body.slice(0, bodyHeight,), width, },),
      ` ${tagsToAnsi(hint,)}`,
    ];
  }

  /** Flatten the server's sections into rows and selectable entries. */
  private buildRows(): void {
    this.entries = [];
    this.rows = [];
    for (const section of this.sections) {
      for (const field of section.fields) {
        this.entries.push({ section, field, },);
        const value = formatValue(field, field.default,);
        const readOnly = field.editable ? "" : " {gray-fg}(read-only){/gray-fg}";
        const restart = field.restart ? " {yellow-fg}(restart){/yellow-fg}" : "";
        this.rows.push(
          `${escapeMarkup(section.title,)} / ${escapeMarkup(field.label,)}: ${
            escapeMarkup(value,)
          }${readOnly}${restart}`,
        );
      }
    }
  }

  /** @returns whether this role may write the field (mirrors the web client) */
  private canEdit(field: ConfigMenuField,): boolean {
    return field.editable && (field.scope !== "admin" || this.role === "admin");
  }

  /** @param index - highlighted catalog row */
  private beginEdit(index: number,): void {
    if (this.saving) { return; }
    const entry = this.entries[index];
    if (entry === undefined || !this.canEdit(entry.field,)) { return; }
    const field = entry.field;
    this.saveError = null;
    if (field.type === "boolean") {
      const current = field.default === true || field.default === "true" || field.default === 1;
      void this.patchAndReload(field, !current,);
      return;
    }

    const input = new PiInput();
    input.prompt = `${escapeMarkup(field.label,)}: `;
    input.mask = field.secret;
    input.setValue(editText(field, field.default,),);
    input.focused = true;
    this.editing = { field, input, };
    this.requestRender();
  }

  /** PATCH the edited value, then re-read the catalog on success. */
  private async saveEdit(): Promise<void> {
    const editing = this.editing;
    if (editing === null || this.saving) { return; }
    await this.patchAndReload(editing.field, coerceValue(editing.field, editing.input.getValue(),),);
  }

  /** @param field - field being written; @param value - typed PATCH value */
  private async patchAndReload(field: ConfigMenuField, value: unknown,): Promise<void> {
    if (this.saving) { return; }
    const open = this.openSeq;
    this.saving = true;
    this.saveError = null;
    this.requestRender();
    const result = await patchConfigMenuValue(field.key, value, this.sessionToken,);
    if (!this.visibleFlag || open !== this.openSeq) { return; }
    this.saving = false;
    if (!result.ok) {
      this.saveError = result.error;
      this.requestRender();
      return;
    }

    this.editing = null;
    this.onConfigApplied?.(field.key, value,);
    await this.refresh(this.menu.getCursor(),);
  }
}
