// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * App shell layout: the chat column (optionally split with the asset sidebar)
 * above the one-row status bar. Split out of `app.ts` to keep that file under
 * its size budget; `app.ts` re-exports `AppShell` for the layout tests.
 */

import { noColor, tagsToAnsi, } from "./ansi";
import type { AssetView, } from "./asset-view";
import type { ChatWidget, } from "./chat";
import { glyph, } from "./glyphs";
import { type Component, padding, theme, truncateToWidth, visibleWidth, } from "./pi";

/** Share of the body width the chat column keeps while the sidebar is open. */
const CHAT_WIDTH_SHARE = 0.7;

/** Narrowest terminal that fits chat (20) + divider (1) + sidebar (4). */
const MIN_SPLIT_WIDTH = 25;

/** Construction inputs for {@link AppShell}. */
interface AppShellOptions {
  chat: ChatWidget;
  assets: AssetView;
  terminalRows: () => number;
}

/** Exported for layout tests; the shell treats it as an internal detail. */
export class AppShell implements Component {
  readonly #chat: ChatWidget;
  readonly #assets: AssetView;
  readonly #terminalRows: () => number;
  #statusRow = "";

  /** @param options - chat widget, sidebar and terminal row source */
  constructor({ chat, assets, terminalRows, }: AppShellOptions,) {
    this.#chat = chat;
    this.#assets = assets;
    this.#terminalRows = terminalRows;
  }

  /**
   * Remember the tagged status row so a repaint, resize or theme switch
   * converts it with the current theme.
   */
  setStatus(row: string,): void {
    this.#statusRow = row;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const total = Math.max(6, this.#terminalRows(),);
    const bodyHeight = total - 1;

    // Below 25 columns the split cannot fit; give the chat the full width and
    // paint a one-line asset summary instead of silently dropping the sidebar.
    const sidebarVisible = this.#assets.isVisible() && width >= MIN_SPLIT_WIDTH;
    const compactAssets = this.#assets.isVisible() && !sidebarVisible;
    const chatWidth = sidebarVisible ? Math.max(20, Math.trunc(width * CHAT_WIDTH_SHARE,),) : width;
    const sidebarWidth = sidebarVisible ? Math.max(4, width - chatWidth - 1,) : 0;
    // The compact strip takes one body row; tell the chat before it renders.
    const bodyRows = bodyHeight - (compactAssets ? 1 : 0);

    this.#chat.setBodyHeight(bodyRows,);
    const left = this.#chat.render(chatWidth,);
    const right = sidebarVisible ? this.#assets.render(sidebarWidth,) : [];

    const rows: string[] = [];
    for (let i = 0; i < bodyRows; i++) {
      const leftRow = left[i] ?? "";
      const leftPad = Math.max(0, chatWidth - visibleWidth(leftRow,),);
      let row = `${leftRow}${padding(leftPad,)}`;
      if (sidebarVisible) {
        const rightRow = right[i] ?? "";
        const rightPad = Math.max(0, sidebarWidth - visibleWidth(rightRow,),);
        const divider = i === 0 && typeof theme !== "undefined" && !noColor()
          ? `${theme.getFgAnsi("warning",)}${glyph("vertical",)}\x1b[39m`
          : glyph("vertical",);

        row += divider + `${rightRow}${padding(rightPad,)}`;
      }

      rows.push(row,);
    }

    if (compactAssets) {
      const line = this.#assets.renderCompact(width,);
      rows.push(`${line}${padding(Math.max(0, width - visibleWidth(line,),),)}`,);
    }

    // Status bar: full-width themed fill with contrast-safe text.
    const statusRaw = tagsToAnsi(this.#statusRow,);
    const statusText = truncateToWidth(statusRaw, Math.max(0, width,),);
    const statusPad = Math.max(0, width - visibleWidth(statusText,),);
    const statusContent = `${statusText}${padding(statusPad,)}`;
    rows.push(
      typeof theme === "undefined" || noColor()
        ? statusContent
        : theme.bgFill("statusLineBg", theme.fgOnBg("text", "statusLineBg", statusContent,),),
    );

    return rows;
  }
}
