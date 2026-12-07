// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness turn queue for the overlay: read-only rows plus cancel for turns
 * that have not started. Pure client state — the HTTP calls live in ./api;
 * this stays a block inside the existing harness screen, not a second one.
 */
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { cancelQueueTurn, loadQueue, type QueuedTurn, } from "./api";

/** Key that cancels the highlighted queued turn. */
export const CANCEL_KEY = "x";
/** Key that opens the enqueue prompt from the queue pane. */
export const ENQUEUE_KEY = "n";
const MAX_VISIBLE = 5;
const MAX_PROMPT_PREVIEW = 40;

/**
 * Format one queue row: status, profile and a single-line prompt preview.
 * @param turn - the canonical queue row
 * @returns blessed markup for the queue block
 */
export function formatQueuedTurn(turn: QueuedTurn,): string {
  const prompt = turn.prompt.replace(/\s+/g, " ",).trim();
  const preview = prompt.length > MAX_PROMPT_PREVIEW
    ? `${prompt.slice(0, MAX_PROMPT_PREVIEW - 1,)}…`
    : prompt;

  const detail = turn.status === "failed" ? `  ${turn.errorCode}` : "";

  return `{cyan-fg}${turn.status}{/cyan-fg}  ${escapeMarkup(turn.profile,)}  ${escapeMarkup(preview,)}${
    escapeMarkup(detail,)
  }`;
}

/** The queued turns plus the operator's cancel key. */
export class TurnQueue {
  private items: QueuedTurn[] = [];
  /** Last load/action failure, rendered as a message, never thrown. */
  private error: string | null = null;
  /** True while a cancel is in flight — a second keypress must not re-post it. */
  private cancelling = false;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* the overlay cancels on an explicit key, not on Enter */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns the loaded turns, newest first */
  getItems(): QueuedTurn[] {
    return this.items;
  }

  /** @returns the turn the cancel key acts on */
  highlighted(): QueuedTurn | undefined {
    return this.items[this.menu.getCursor()];
  }

  /** @returns true when at least one turn is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the queue.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadQueue(sessionToken,);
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
   * Cancel the highlighted turn when it is still queued, then reload.
   * @param sessionToken - admin session token
   * @throws never — a refusal lands on the rendered message
   */
  async cancel(sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.cancelling) { return; }
    if (target.status !== "queued") {
      this.error = "only queued turns can be cancelled";
      return;
    }

    this.cancelling = true;
    try {
      const result = await cancelQueueTurn(target.id, sessionToken,);
      if (!result.ok) {
        this.error = result.error;
        return;
      }

      await this.load(sessionToken,);
    } finally {
      this.cancelling = false;
    }
  }

  /** Route the navigation keys to the queue cursor. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * The load/action error, when there are no rows to show it beside.
   * @returns the message, or null when the queue loaded fine
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the queue block: header, rows and the key hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when nothing is queued
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? " ←" : "";
    const lines: string[] = [
      `{bold}Turn queue${marker}{/bold}`,
      ...this.menu.render(width,),
    ];

    if (this.error !== null) {
      lines.push(`{red-fg}Last action failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(
      `{gray-fg}[${ENQUEUE_KEY}] enqueue  [${CANCEL_KEY}] cancel queued  [Tab] switch list{/gray-fg}`,
    );

    return lines;
  }

  private rows(): string[] {
    return this.items.map((item,) => formatQueuedTurn(item,));
  }
}
