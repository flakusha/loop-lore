// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Menu list — the shared replacement for the blessed `list` widgets.
 *
 * A vertical list of pre-formatted rows with a cursor, Up/Down (plus optional
 * vi `j`/`k`) navigation and Enter selection. pi-tui's `SelectList` was
 * considered and rejected: it owns a type-to-filter input, which would change
 * the pickers' UX (letters like `c`/`p`/`r` are action keys there, not filter
 * text). This component keeps the exact key surface the overlays had.
 */

import { tagsToAnsi, } from "./ansi";
import { type Component, type Focusable, matchesKey, padding, theme, visibleWidth, } from "./pi";

/** Construction options for {@link MenuList}. */
export interface MenuListOptions {
  /** Current rows, already formatted (blessed-tagged; converted here). */
  rows: () => string[];
  /** Invoked with the row index on Enter. */
  onSelect: (index: number,) => void;
  /** Bind `j`/`k` as Up/Down (the old widgets' `vi: true`). */
  vi?: boolean;
}

/** */
export class MenuList implements Component, Focusable {
  focused = false;
  /** Highlighted row; the owner reads it for its own action keys. */
  cursor = 0;
  readonly #rows: () => string[];
  readonly #onSelect: (index: number,) => void;
  readonly #vi: boolean;
  /** Top visible row when the list outgrows the viewport. */
  #scrollOffset = 0;
  #height = 10;

  /**
   * @param options - rows source, selection callback, vi keys
   */
  constructor(options: MenuListOptions,) {
    this.#rows = options.rows;
    this.#onSelect = options.onSelect;
    this.#vi = options.vi ?? false;
  }

  /** Clamp the cursor after the row source changed size. */
  resetCursor(): void {
    this.cursor = 0;
    this.#scrollOffset = 0;
  }

  /**
   * @param height - viewport height the next render will use
   */
  setHeight(height: number,): void {
    this.#height = Math.max(1, height,);
  }

  /**
   * @returns currently highlighted row index
   */
  getCursor(): number {
    return this.cursor;
  }

  /**
   * @param index - row to highlight, clamped to the row range
   */
  setCursor(index: number,): void {
    const count = this.#rows().length;
    if (count === 0) { return; }
    this.#moveTo(index, count,);
  }

  /** Move the cursor and keep the viewport around it. */
  #moveTo(index: number, count: number,): void {
    this.cursor = Math.max(0, Math.min(count - 1, index,),);
    if (this.cursor < this.#scrollOffset) { this.#scrollOffset = this.cursor; }
    if (this.cursor >= this.#scrollOffset + this.#height) {
      this.#scrollOffset = this.cursor - this.#height + 1;
    }
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const raw = this.#rows();
    if (raw.length === 0) { return []; }
    if (this.cursor < this.#scrollOffset) { this.#scrollOffset = this.cursor; }
    if (this.cursor >= this.#scrollOffset + this.#height) {
      this.#scrollOffset = this.cursor - this.#height + 1;
    }

    const end = Math.min(raw.length, this.#scrollOffset + this.#height,);
    const rows: string[] = [];
    for (let i = this.#scrollOffset; i < end; i++) {
      const line = tagsToAnsi(raw[i]!,);
      const marker = i === this.cursor ? "> " : "  ";
      // Highlight the cursor row with the theme's selected background and a
      // contrast-safe foreground, padded to the full row width.
      if (i === this.cursor) {
        const pad = Math.max(0, width - 2 - visibleWidth(line,),);
        const content = `${marker}${line}${padding(pad,)}`;
        rows.push(
          typeof theme === "undefined"
            ? content
            : theme.bgFill("selectedBg", theme.fgOnBg("text", "selectedBg", content,),),
        );
      } else {
        rows.push(`${marker}${line}`,);
      }
    }

    return rows;
  }

  /**
   * Up/Down/Home/End/PageUp/PageDown/Enter (plus vi `j`/`k` when enabled).
   * Other keys are ignored so the owning overlay's own action keys keep working.
   * @param data - raw key data from pi-tui
   */
  handleInput(data: string,): void {
    const count = this.#rows().length;
    if (count === 0) { return; }
    if (matchesKey(data, "up",) || (this.#vi && data === "k")) {
      this.#moveTo(this.cursor === 0 ? count - 1 : this.cursor - 1, count,);
    } else if (matchesKey(data, "down",) || (this.#vi && data === "j")) {
      this.#moveTo(this.cursor + 1 === count ? 0 : this.cursor + 1, count,);
    } else if (matchesKey(data, "home",)) {
      this.#moveTo(0, count,);
    } else if (matchesKey(data, "end",)) {
      this.#moveTo(count - 1, count,);
    } else if (matchesKey(data, "pageUp",)) {
      this.#moveTo(this.cursor - this.#height, count,);
    } else if (matchesKey(data, "pageDown",)) {
      this.#moveTo(this.cursor + this.#height, count,);
    } else if (matchesKey(data, "enter",)) {
      this.#onSelect(this.cursor,);
    }
  }
}
