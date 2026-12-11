// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only tooling failure reports for the overlay: the rows
 * `GET /harness/reports` returns. The HTTP call lives in ./api; this pane only
 * lists and navigates — no writes and no second screen.
 */
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { loadReports, type ReportRow, } from "./api";

/** How many report rows the block shows at once. */
const MAX_VISIBLE = 5;
const MAX_DETAIL = 48;

/**
 * Format one report row as a compact blessed markup line.
 * @param row - one report row from the API
 * @returns blessed markup for the reports block
 */
export function formatReportRow(row: ReportRow,): string {
  const detail = row.detail.replace(/\s+/g, " ",).trim();
  const short = detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL - 1,)}…` : detail;
  const count = row.count > 1 ? ` x${row.count}` : "";
  return `{cyan-fg}${escapeMarkup(row.ts,)}{/cyan-fg} ${escapeMarkup(row.source,)}/${escapeMarkup(row.category,)} ${
    escapeMarkup(row.tool,)
  }${count}  ${escapeMarkup(short,)}`;
}

/** Observation only: no writes, no report mutation. */
export class HarnessReports {
  private items: ReportRow[] = [];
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

  /** @returns the loaded report rows */
  getItems(): ReportRow[] {
    return this.items;
  }

  /** @returns true when at least one row is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the reports.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadReports(sessionToken,);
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

  /** Route navigation keys to the row cursor; no key mutates reports. */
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
   * Render the reports block: header, rows and the tab hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when there are no reports
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? " ←" : "";
    const lines: string[] = [
      `{bold}Reports${marker}{/bold}`,
      ...this.menu.render(width,),
    ];

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return this.items.map((row,) => formatReportRow(row,));
  }
}
