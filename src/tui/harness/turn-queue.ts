// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness turn queue for the overlay: read-only rows plus cancel for turns
 * that have not started, a priority bump for queued rows and an interrupt
 * for running ones. Pure client state — the HTTP calls live in ./api; this
 * stays a block inside the existing harness screen, not a second one.
 */
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import {
  cancelQueueTurn,
  type HarnessQueueFilters,
  interruptQueueTurn,
  loadQueue,
  type QueuedTurn,
  setQueueTurnPriority,
} from "./api";

/** Key that cancels the highlighted queued turn. */
export const CANCEL_KEY = "x";
/** Key that bumps the highlighted queued turn's priority by one step. */
export const PRIORITY_KEY = "p";
/** Key that interrupts the highlighted running turn. */
export const INTERRUPT_KEY = "X";
/** Key that opens the enqueue prompt from the queue pane. */
export const ENQUEUE_KEY = "n";
const MAX_VISIBLE = 5;
const MAX_PROMPT_PREVIEW = 40;

/**
 * Collapse whitespace and cap one queue-row field.
 * @param text - raw field text from the wire body
 * @returns a single-line preview of at most `MAX_PROMPT_PREVIEW` characters
 */
function previewField(text: string,): string {
  const flat = text.replace(/\s+/g, " ",).trim();
  return flat.length > MAX_PROMPT_PREVIEW ? `${flat.slice(0, MAX_PROMPT_PREVIEW - 1,)}…` : flat;
}

/**
 * Format one queue row: status, profile and a single-line prompt preview.
 * A failed turn appends its readable error code and the stored message
 * (the provider limit detail lives there).
 * @param turn - the canonical queue row
 * @returns blessed markup for the queue block
 */
export function formatQueuedTurn(turn: QueuedTurn,): string {
  const detail = turn.status === "failed"
    ? `  ${turn.errorCode.replace(/_/g, " ",)}  ${previewField(turn.errorMessage,)}`
    : "";

  return `{cyan-fg}${turn.status}{/cyan-fg}  ${escapeMarkup(turn.profile,)}  prio ${turn.priority}  ${
    escapeMarkup(previewField(turn.prompt,),)
  }${escapeMarkup(detail,)}`;
}

/**
 * Compact per-status counts for the queue header (status-line pattern).
 * @param turns - the loaded turns
 * @returns e.g. "queued 2 · running 1 · failed 1", or "" when empty
 */
export function formatQueueStatusLine(turns: readonly QueuedTurn[],): string {
  const counts = new Map<string, number>();
  for (const turn of turns) { counts.set(turn.status, (counts.get(turn.status,) ?? 0) + 1,); }
  return ["queued", "running", "failed", "cancelled", "completed",]
    .filter((status,) => counts.has(status,))
    .map((status,) => `${status} ${counts.get(status,)}`)
    .join(" · ",);
}

/**
 * Stable-group turns by chat (first-appearance group order, loaded order
 * inside each group) so the queue reads as a tree. Cursor mapping stays
 * 1:1 because grouping only reorders at load time.
 * @param turns - the loaded turns
 * @returns the same turns reordered group-first
 */
export function groupQueuedTurnsByChat(turns: readonly QueuedTurn[],): QueuedTurn[] {
  const groups = new Map<string, QueuedTurn[]>();
  for (const turn of turns) {
    const group = groups.get(turn.chatId,) ?? [];
    group.push(turn,);
    groups.set(turn.chatId, group,);
  }

  return [...groups.values(),].flat();
}

/** The queued turns plus the operator's cancel key. */
export class TurnQueue {
  private items: QueuedTurn[] = [];
  /** Last load/action failure, rendered as a message, never thrown. */
  private error: string | null = null;
  /** True while a queue POST (cancel/priority/interrupt) is in flight — a second keypress must not re-post it. */
  private acting = false;
  /** Monotonic load generation; only the newest load may commit its rows. */
  private loadSeq = 0;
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
  async load(sessionToken: string | undefined, filters: HarnessQueueFilters = {},): Promise<void> {
    const seq = ++this.loadSeq;
    const result = await loadQueue(undefined, sessionToken, filters,);
    if (seq !== this.loadSeq) { return; }
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    // The TUI does not re-validate the wire body; a malformed one must not
    // leave the list undefined.
    this.items = groupQueuedTurnsByChat(Array.isArray(result.data.items,) ? result.data.items : [],);
    this.menu.resetCursor();
  }

  /**
   * Cancel the highlighted turn when it is still queued, then reload.
   * @param sessionToken - admin session token
   * @throws never — a refusal lands on the rendered message
   */
  async cancel(sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.acting) { return; }
    if (target.status !== "queued") {
      this.error = "only queued turns can be cancelled";
      return;
    }

    await this.act(sessionToken, () => cancelQueueTurn(target.id, sessionToken,),);
  }

  /**
   * Set the highlighted queued turn's priority to an exact integer, then reload.
   * @param sessionToken - admin session token
   * @param priority - the exact server priority to store
   * @throws never — a refusal lands on the rendered message
   */
  async setPriority(sessionToken: string | undefined, priority: number,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.acting) { return; }
    if (target.status !== "queued") {
      this.error = "only queued turns can be re-prioritised";
      return;
    }

    await this.act(sessionToken, () => setQueueTurnPriority(target.id, priority, sessionToken,),);
  }

  /**
   * Bump the highlighted queued turn from its current server priority, then reload.
   * @param sessionToken - admin session token
   * @throws never — a refusal lands on the rendered message
   */
  async bumpPriority(sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target) { return; }
    await this.setPriority(sessionToken, target.priority + 1,);
  }

  /**
   * Interrupt the highlighted running turn — the hard stop that reaches
   * another instance's turn too — then reload.
   * @param sessionToken - admin session token
   * @throws never — a refusal lands on the rendered message
   */
  async interrupt(sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.acting) { return; }
    if (target.status !== "running") {
      this.error = "only running turns can be interrupted";
      return;
    }

    await this.act(sessionToken, () => interruptQueueTurn(target.id, sessionToken,),);
  }

  /**
   * Run one queue POST under the shared in-flight guard, surfacing the
   * server's refusal the way cancel always has.
   * @param sessionToken - admin session token
   * @param post - the mutating call to run
   */
  private async act(
    sessionToken: string | undefined,
    post: () => Promise<{ ok: boolean; error?: string }>,
  ): Promise<void> {
    this.acting = true;
    try {
      const result = await post();
      if (!result.ok) {
        this.error = result.error ?? "the queue action failed";
        return;
      }

      await this.load(sessionToken,);
    } finally {
      this.acting = false;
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

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const lines: string[] = [
      `{bold}Turn queue${marker}{/bold}  ${formatQueueStatusLine(this.items,)}`,
      ...this.menu.render(width,),
    ];

    if (this.error !== null) {
      lines.push(`{red-fg}Last action failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(
      `{gray-fg}[${ENQUEUE_KEY}] enqueue  [${CANCEL_KEY}] cancel queued  [${PRIORITY_KEY}] bump priority  [P] exact priority  [f] filter  [${INTERRUPT_KEY}] interrupt running  [Tab] switch list{/gray-fg}`,
    );

    return lines;
  }

  private rows(): string[] {
    let previousChat: string | null = null;
    return this.items.map((item,) => {
      const line = formatQueuedTurn(item,);
      if (item.chatId === previousChat) { return line; }
      previousChat = item.chatId;
      return "{bold}" + escapeMarkup(item.chatId,) + "{/bold}  " + line;
    },);
  }
}
