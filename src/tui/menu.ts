// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Menu list — the shared replacement for the blessed `list` widgets.
 *
 * A vertical list of pre-formatted rows with a cursor, Up/Down (plus optional
 * vi `j`/`k`) navigation and Enter selection. pi-tui's `SelectList` was
 * considered and rejected: it owns a type-to-filter input, which would change
 * the pickers' UX (letters like `c`/`p`/`r` are action keys there, not filter
 * text). This component keeps the exact key surface the overlays had, plus an
 * opt-in `/` substring filter that preserves source indices on selection.
 */

import { tagsToAnsi, } from "./ansi";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, padding, theme, visibleWidth, } from "./pi";

/** Strip blessed tags (and restore `{open}`/`{close}`) before query matching. */
function stripTags(text: string,): string {
  return text.replace(
    /\{(\/?)([a-z0-9-]+)\}/gi,
    (_whole, slash: string, name: string,) => !slash && name === "open" ? "{" : !slash && name === "close" ? "}" : "",
  );
}

/** Construction options for {@link MenuList}. */
export interface MenuListOptions {
  /** Current rows, already formatted (blessed-tagged; converted here). */
  rows: () => string[];
  /** Invoked with the row index on Enter. */
  onSelect: (index: number,) => void;
  /** Bind `j`/`k` as Up/Down (the old widgets' `vi: true`). */
  vi?: boolean;
  /** Let `/` open an in-list substring filter; action letters work outside it. */
  filterable?: boolean;
}

/** */
export class MenuList implements Component, Focusable {
  focused = false;
  /** Highlighted SOURCE row; the owner reads it for its own action keys. */
  cursor = 0;
  readonly #rows: () => string[];
  readonly #onSelect: (index: number,) => void;
  readonly #vi: boolean;
  readonly #filterable: boolean;
  #filtering = false;
  #filter = "";
  /** Source indices of the rows matching `#filter`. */
  #matches: number[] = [];
  /** Cursor within the visible rows (identity with `cursor` when unfiltered). */
  #visibleCursor = 0;
  /** Top visible row when the list outgrows the viewport. */
  #scrollOffset = 0;
  #height = 10;

  /**
   * @param options - rows source, selection callback, vi keys, filter opt-in
   */
  constructor(options: MenuListOptions,) {
    this.#rows = options.rows;
    this.#onSelect = options.onSelect;
    this.#vi = options.vi ?? false;
    this.#filterable = options.filterable ?? false;
  }

  /** Clamp the cursor after the row source changed size and clear any filter. */
  resetCursor(): void {
    this.cursor = 0;
    this.#visibleCursor = 0;
    this.#scrollOffset = 0;
    this.#filtering = false;
    this.#filter = "";
    this.#matches = [];
  }

  /**
   * @param height - viewport height the next render will use
   */
  setHeight(height: number,): void {
    this.#height = Math.max(1, height,);
  }

  /**
   * @returns currently highlighted source index in `rows()`, even when filtered
   */
  getCursor(): number {
    return this.cursor;
  }

  /** @returns whether `/` filter mode is active */
  isFiltering(): boolean {
    return this.#filtering;
  }

  /** @returns current filter query (empty outside filter mode) */
  getFilter(): string {
    return this.#filter;
  }

  /**
   * @param index - source row to highlight, clamped to the visible row range
   */
  setCursor(index: number,): void {
    const count = this.#syncMatches();
    if (count === 0) { return; }
    this.#moveTo(this.#filtering ? Math.max(0, this.#matches.indexOf(index,),) : index, count,);
  }

  /** Viewport rows available for list rows (filter line reserves one). */
  #viewport(): number {
    return Math.max(1, this.#height - (this.#filtering ? 1 : 0),);
  }

  /** Recompute matches when filtering and return the visible row count. */
  #syncMatches(): number {
    const rows = this.#rows();
    if (!this.#filtering) {
      this.cursor = Math.min(this.cursor, Math.max(0, rows.length - 1,),);
      this.#visibleCursor = this.cursor;
      return rows.length;
    }

    const query = this.#filter.toLowerCase();
    this.#matches = [];
    for (let i = 0; i < rows.length; i++) {
      if (stripTags(rows[i]!,).toLowerCase().includes(query,)) { this.#matches.push(i,); }
    }

    return this.#matches.length;
  }

  /** Move the visible cursor and keep the viewport around it. */
  #moveTo(index: number, count: number,): void {
    this.#visibleCursor = count === 0 ? 0 : Math.max(0, Math.min(count - 1, index,),);
    this.cursor = this.#filtering ? (this.#matches[this.#visibleCursor] ?? 0) : this.#visibleCursor;
    const viewport = this.#viewport();
    if (this.#visibleCursor < this.#scrollOffset) { this.#scrollOffset = this.#visibleCursor; }
    if (this.#visibleCursor >= this.#scrollOffset + viewport) {
      this.#scrollOffset = Math.max(0, this.#visibleCursor - viewport + 1,);
    }
  }

  /** Recompute visible rows after a query edit, starting at the first match. */
  #editFilter(): void {
    const count = this.#syncMatches();
    this.#scrollOffset = 0;
    this.#moveTo(0, count,);
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const count = this.#syncMatches();
    this.#moveTo(this.#visibleCursor, count,);
    const filterLine = this.#filtering
      ? [`{bold}/{/bold} ${escapeMarkup(this.#filter,)} {gray-fg}(${count}){/gray-fg}`,]
      : [];

    if (count === 0) { return filterLine; }

    const raw = this.#rows();
    const end = Math.min(count, this.#scrollOffset + this.#viewport(),);
    const rows: string[] = [];
    for (let i = this.#scrollOffset; i < end; i++) {
      const source = this.#filtering ? this.#matches[i]! : i;
      const line = tagsToAnsi(raw[source]!,);
      const selected = i === this.#visibleCursor;
      const marker = selected ? "> " : "  ";
      // Highlight the cursor row with the theme's selected background and a
      // contrast-safe foreground, padded to the full row width.
      if (selected) {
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

    return [...filterLine, ...rows,];
  }

  /**
   * Up/Down/Home/End/PageUp/PageDown/Enter (plus vi `j`/`k` when enabled), or
   * `/` to start an opt-in filter. While filtering, printable keys edit the
   * query, Up/Down move through matches, Enter selects and Esc clears the
   * filter; every other key is ignored so overlays keep their action keys.
   * @param data - raw key data from pi-tui
   */
  handleInput(data: string,): void {
    const count = this.#syncMatches();
    if (!this.#filtering) {
      if (this.#filterable && data === "/") {
        this.#filtering = true;
        this.#filter = "";
        this.#visibleCursor = 0;
        this.#scrollOffset = 0;
        this.#editFilter();
        return;
      }

      if (count === 0) { return; }
      if (matchesKey(data, "up",) || (this.#vi && data === "k")) {
        this.#moveTo(this.#visibleCursor === 0 ? count - 1 : this.#visibleCursor - 1, count,);
      } else if (matchesKey(data, "down",) || (this.#vi && data === "j")) {
        this.#moveTo(this.#visibleCursor + 1 === count ? 0 : this.#visibleCursor + 1, count,);
      } else if (matchesKey(data, "home",)) {
        this.#moveTo(0, count,);
      } else if (matchesKey(data, "end",)) {
        this.#moveTo(count - 1, count,);
      } else if (matchesKey(data, "pageUp",)) {
        this.#moveTo(this.#visibleCursor - this.#height, count,);
      } else if (matchesKey(data, "pageDown",)) {
        this.#moveTo(this.#visibleCursor + this.#height, count,);
      } else if (matchesKey(data, "enter",)) {
        this.#onSelect(this.cursor,);
      }

      return;
    }

    if (matchesKey(data, "escape",)) {
      this.#filter = "";
      this.#filtering = false;
      this.#matches = [];
      const all = this.#syncMatches();
      this.#moveTo(this.cursor, all,);
      return;
    }

    if (matchesKey(data, "up",)) {
      this.#moveTo(count === 0 || this.#visibleCursor === 0 ? count - 1 : this.#visibleCursor - 1, count,);
    } else if (matchesKey(data, "down",)) {
      this.#moveTo(count === 0 ? 0 : this.#visibleCursor + 1 === count ? 0 : this.#visibleCursor + 1, count,);
    } else if (matchesKey(data, "backspace",)) {
      this.#filter = this.#filter.slice(0, -1,);
      this.#editFilter();
    } else if (data.length === 1 && data >= " " && data !== "\x7f") {
      this.#filter += data;
      this.#editFilter();
    } else if (matchesKey(data, "enter",) && count > 0) {
      this.#onSelect(this.cursor,);
    }
  }
}
