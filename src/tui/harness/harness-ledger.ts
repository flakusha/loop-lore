// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Raw usage ledger for the overlay: the rows `GET /harness/ledger` returns.
 * The HTTP call lives in ./api; this pane only lists and navigates — no
 * writes and no second screen.
 */
import { toDate, } from "../../utils/date";
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type LedgerRow, loadLedger, } from "./api";

/** How many ledger rows the block shows at once. */
const MAX_VISIBLE = 5;

/**
 * Format one raw ledger row: profile, window dispatches, day tokens and the
 * quota reset timestamp the server reported.
 * @param row - one row from the ledger view
 * @returns blessed markup for the ledger block
 */
export function formatLedgerRow(row: LedgerRow,): string {
  const reset = row.quotaResetAt === null
    ? "never"
    : toDate(row.quotaResetAt,).toISOString();

  return `{cyan-fg}${
    escapeMarkup(row.profile,)
  }{/cyan-fg}  ${row.dispatchesInWindow} disp  ${row.tokensInDay} tok  reset ${reset}`;
}

/** Observation only: no writes, no breaker state, no usage-pane changes. */
export class HarnessLedger {
  private items: LedgerRow[] = [];
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* read-only: Enter does nothing */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns the raw ledger rows, in insertion order */
  getItems(): LedgerRow[] {
    return this.items;
  }

  /** @returns true when at least one row is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the ledger rows.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadLedger(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    // A malformed wire body must not leave the row list undefined.
    this.items = Array.isArray(result.data.items,) ? result.data.items : [];
    this.menu.resetCursor();
  }

  /** Route navigation keys to the row cursor; no key mutates the ledger. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * The load error, when there are no rows to show it beside.
   * @returns the message, or null when the rows loaded fine
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the ledger block: header, rows and the tab hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when the ledger has no rows
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const lines: string[] = [
      `{bold}Ledger${marker}{/bold}`,
      ...this.menu.render(width,),
    ];

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return this.items.map((row,) => formatLedgerRow(row,));
  }
}
