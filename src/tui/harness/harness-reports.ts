// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only tooling failure reports for the overlay: the rows
 * `GET /harness/reports` returns. The HTTP call lives in ./api; this pane only
 * lists and navigates — no writes and no second screen.
 */
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type HarnessReportFilters, loadReports, type ReportRow, } from "./api";

/** How many report rows the block shows at once. */
const MAX_VISIBLE = 5;
const MAX_DETAIL = 48;
/** One page of reports; the route caps `limit` at 200. */
const PAGE_SIZE = 50;
/** `f` cycles these; undefined means no source filter. */
const SOURCE_FILTERS = [undefined, "assistant", "harness", "giwt", "check",] as const;
/** `c` cycles these; undefined means no category filter. */
const CATEGORY_FILTERS = [
  undefined,
  "tooling_failure",
  "retry_exhausted",
  "persistent_failure",
  "performance",
] as const;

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
  /** Unpaginated count for the active filters, from the server. */
  private total = 0;
  /** Page window start; `n`/`p` move it by one page. */
  private offset = 0;
  /** Indexes into SOURCE_FILTERS / CATEGORY_FILTERS. */
  private sourceIndex = 0;
  private categoryIndex = 0;
  /** Reused by paging/filter reloads; refreshed by every load(). */
  private token: string | undefined;
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;

  /**
   * @param requestRender - repaint hook for async page/filter reloads
   */
  constructor(requestRender: () => void = () => {
    /* no host wired: tests read render() directly */
  },) {
    this.requestRender = requestRender;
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
    this.token = sessionToken;
    const filters: HarnessReportFilters = {
      limit: PAGE_SIZE,
      offset: this.offset,
      source: SOURCE_FILTERS[this.sourceIndex],
      category: CATEGORY_FILTERS[this.categoryIndex],
    };

    const result = await loadReports(sessionToken, filters,);
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    // A malformed wire body must not leave the row list undefined.
    this.items = Array.isArray(result.data.items,) ? result.data.items : [];
    this.total = typeof result.data.total === "number" ? result.data.total : this.items.length;
    this.menu.resetCursor();
  }

  /** @returns true when a source or category filter is active */
  hasFilters(): boolean {
    return this.sourceIndex > 0 || this.categoryIndex > 0;
  }

  /**
   * Route keys: `n`/`p` page, `f`/`c` cycle the server filters, the rest
   * navigate the row cursor. No key mutates a report.
   */
  handleInput(data: string,): void {
    if (data === "n") {
      void this.page(1,);
      return;
    }

    if (data === "p") {
      void this.page(-1,);
      return;
    }

    if (data === "f") {
      this.sourceIndex = (this.sourceIndex + 1) % SOURCE_FILTERS.length;
      this.offset = 0;
      void this.reload();
      return;
    }

    if (data === "c") {
      this.categoryIndex = (this.categoryIndex + 1) % CATEGORY_FILTERS.length;
      this.offset = 0;
      void this.reload();
      return;
    }

    this.menu.handleInput(data,);
  }

  private async page(delta: number,): Promise<void> {
    const next = this.offset + delta * PAGE_SIZE;
    if (next < 0 || next >= this.total) { return; }
    this.offset = next;
    await this.reload();
  }

  private async reload(): Promise<void> {
    await this.load(this.token,);
    this.requestRender();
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
    if (this.items.length === 0 && !this.hasFilters()) { return []; }

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const page = Math.floor(this.offset / PAGE_SIZE,) + 1;
    const pages = Math.max(1, Math.ceil(this.total / PAGE_SIZE,),);
    const source = SOURCE_FILTERS[this.sourceIndex] ?? "all";
    const category = CATEGORY_FILTERS[this.categoryIndex] ?? "all";
    const lines: string[] = [
      `{bold}Reports${marker}{/bold} {gray-fg}page ${page}/${pages} · ${this.total} rows · ${escapeMarkup(source,)}/${
        escapeMarkup(category,)
      }{/gray-fg}`,
    ];

    if (this.items.length === 0) {
      lines.push(`{gray-fg}(no reports on this page){/gray-fg}`,);
    } else {
      lines.push(...this.menu.render(width,),);
    }

    lines.push(`{gray-fg}[n] next [p] prev [f] source [c] category [Tab] switch list{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return this.items.map((row,) => formatReportRow(row,));
  }
}
