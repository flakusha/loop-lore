// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pending repo-access escalations for the harness overlay: recorded root
 * change requests, the shared approve/deny keys and the rendered block.
 * Pure client state — the HTTP calls live in ./api; this stays a block inside
 * the existing harness screen, not a second one.
 */
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { decideEscalation, loadEscalations, type PendingEscalation, type PermissionDecision, } from "./api";
import { APPROVE_KEY, DENY_KEY, } from "./pending-requests";

/** How many requests the block shows at once. */
const MAX_VISIBLE = 5;

/**
 * Format one escalation row: kind, principal, target and rationale.
 * @param item - the canonical escalation row
 * @returns blessed markup for the escalation block
 */
export function formatEscalation(item: PendingEscalation,): string {
  const rationale = item.rationale.replace(/\s+/g, " ",).trim();
  const detail = rationale.length > 0 ? `  ${escapeMarkup(rationale,)}` : "";

  return `{cyan-fg}${escapeMarkup(item.kind,)}{/cyan-fg}  ${escapeMarkup(item.subjectId,)}  ${
    escapeMarkup(item.targetPath,)
  }${detail}`;
}

/** The pending escalations plus the operator's approve/deny actions. */
export class PendingEscalations {
  private items: PendingEscalation[] = [];
  /** Last load/decision failure, rendered as a message, never thrown. */
  private error: string | null = null;
  /** True while a decision is in flight — a second key must not re-post it. */
  private deciding = false;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* the overlay decides on explicit keys, not on Enter */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns the pending requests, oldest first */
  getItems(): PendingEscalation[] {
    return this.items;
  }

  /** @returns the request the approve/deny keys act on */
  highlighted(): PendingEscalation | undefined {
    return this.items[this.menu.getCursor()];
  }

  /** @returns true when at least one request is pending */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the escalation queue.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadEscalations(sessionToken,);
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

  /**
   * Decide the highlighted request, then reload the queue.
   * @param decision - `approve` (one later root change) or `deny`
   * @param sessionToken - admin session token
   * @throws never — a refusal lands on the rendered message
   */
  async decide(decision: PermissionDecision, sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.deciding) { return; }

    this.deciding = true;
    try {
      const result = await decideEscalation(target.id, decision, sessionToken,);
      if (!result.ok) {
        this.error = result.error;
        return;
      }

      await this.load(sessionToken,);
    } finally {
      this.deciding = false;
    }
  }

  /** Route the navigation keys to the escalation cursor. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * The load error, when there are no rows to show it beside.
   * @returns the message, or null when the queue loaded fine
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the escalation block: header, rows and the key hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when nothing is pending
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const lines: string[] = [
      `{bold}Escalations${marker}{/bold}`,
      ...this.menu.render(width,),
    ];

    if (this.error !== null) {
      lines.push(`{red-fg}Last action failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(
      `{gray-fg}[${APPROVE_KEY}] approve  [${DENY_KEY}] deny  [Tab] switch list{/gray-fg}`,
    );

    return lines;
  }

  private rows(): string[] {
    return this.items.map((item,) => formatEscalation(item,));
  }
}
