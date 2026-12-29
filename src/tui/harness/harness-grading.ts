// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only shadow-grading pane for the overlay: the bounded aggregate rows
 * `GET /admin/grading/runs` returns. Navigation only — no writes.
 */
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type GradingRunRow, loadGradingRuns, } from "./api";

/** How many grading rows the block shows at once. */
const MAX_VISIBLE = 5;

/** Missing values render as "unknown", never zero. */
function cell(value: string | number | null,): string {
  return escapeMarkup(value === null || value === "" ? "unknown" : String(value,),);
}

/**
 * Format one aggregate grading-run row.
 * @param row - one row from the grading-runs view
 * @returns blessed markup for the grading block
 */
export function formatGradingRow(row: GradingRunRow,): string {
  return `{cyan-fg}${cell(row.status,)}{/cyan-fg}  ${cell(row.kind,)}  rubric ${cell(row.rubricVersion,)}  obs ${
    cell(row.stats.observations,)
  }  chars ${cell(row.stats.characteristics,)}  started ${cell(row.startedAt,)}`;
}

/** Observation only: no writes, no breaker state, no grading controls. */
export class HarnessGrading {
  private items: GradingRunRow[] = [];
  private truncated = false;
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.items.map((row,) => formatGradingRow(row,)),
      onSelect: () => {
        /* read-only: Enter does nothing */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns the grading rows, newest first as served */
  getItems(): GradingRunRow[] {
    return this.items;
  }

  /** @returns true when at least one row is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the bounded grading-run summaries.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadGradingRuns(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.truncated = false;
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    this.items = Array.isArray(result.data.rows,) ? result.data.rows : [];
    this.truncated = result.data.truncated === true;
    this.menu.resetCursor();
  }

  /** Route navigation keys to the row cursor; no key mutates anything. */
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
   * Render the grading block: summary, rows and the tab hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when the pane has no rows
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? " ←" : "";
    const completed = this.items.filter((row,) => row.status === "completed").length;
    const observations = this.items.reduce((sum, row,) => sum + (row.stats.observations ?? 0), 0,);
    const partial = this.truncated ? "  (partial: scan cap reached)" : "";
    const lines: string[] = [
      `{bold}Grading${marker}{/bold}`,
      `completed ${completed}/${this.items.length}  observations ${observations}${partial}`,
      ...this.menu.render(width,),
    ];

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);

    return lines;
  }
}
