// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only harness model discovery for the overlay: the models each profile
 * reports or falls back to. Pure client state — the HTTP call lives in ./api;
 * this stays a block inside the existing harness screen, not a second one.
 */
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type DiscoveredModel, loadModels, } from "./api";

/** How many models the block shows at once. */
const MAX_VISIBLE = 5;

/**
 * Format one discovered model row: source, profile, harness/model and the
 * fallback reason when the row is static.
 * @param item - the canonical model row
 * @returns blessed markup for the models block
 */
export function formatDiscoveredModel(item: DiscoveredModel,): string {
  const reason = item.reason ? `  (${escapeMarkup(item.reason,)})` : "";

  return `{cyan-fg}${escapeMarkup(item.source,)}{/cyan-fg}  ${escapeMarkup(item.profile,)}  ${
    escapeMarkup(item.harness,)
  }/${escapeMarkup(item.model,)}${reason}`;
}

/** The discovered models — listing only, no profile or key mutations. */
export class HarnessModels {
  private items: DiscoveredModel[] = [];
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

  /** @returns the discovered models, profiles in preference order */
  getItems(): DiscoveredModel[] {
    return this.items;
  }

  /** @returns true when at least one model is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the discovery list.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadModels(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    // The TUI does not re-validate the wire body; a malformed one must not
    // leave the list undefined.
    this.items = Array.isArray(result.data.items,) ? result.data.items : [];
    this.menu.resetCursor();
  }

  /** Route the navigation keys to the models cursor. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * The load error, when there are no rows to show it beside.
   * @returns the message, or null when the list loaded fine
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the models block: header, rows and the tab hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when nothing was discovered
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const lines: string[] = [
      `{bold}Models${marker}{/bold}`,
      ...this.menu.render(width,),
    ];

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return this.items.map((item,) => formatDiscoveredModel(item,));
  }
}
