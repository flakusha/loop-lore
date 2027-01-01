// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Full-screen battle result log: the "result overlay" of the TUI half of
 * D4-C. Opened with `b` from the chat, it owns the keyboard, scrolls the
 * remembered log with the usual keys, cycles between remembered battles with
 * `[`/`]`, and is dismissed by Escape/q through the shell's overlay chain.
 */
import { tagsToAnsi, } from "./ansi";
import { battleOutcomeLabel, formatBattleLogRows, } from "./chat/battle-card";
import type { BattleLogState, } from "./chat/battle-pointer";
import type { BattleCardEntry, } from "./chat/battle-types";
import { wrapTaggedLines, } from "./chat/display";
import { renderFramed, } from "./frame";
import { tuiT, } from "./i18n";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, ScrollView, } from "./pi";

/** Construction options for {@link BattleLogOverlay}. */
export interface BattleLogOverlayOptions {
  /** Remembered and history battles for the active chat, newest first. */
  entries: () => readonly BattleCardEntry[];
  /** Lazy payload state for a battle id (history cards). */
  logState?: (battleId: string,) => BattleLogState;
  /** Ask the owner to fetch a battle's full log once; called only on open. */
  onOpenBattle?: (battleId: string,) => void;
  onRequestRender?: () => void;
  getViewportRows?: () => number;
}

/** Repaint no-op when the host supplies no hook. */
const noop = (): undefined => undefined;

/** Scrollable battle result log, one remembered battle at a time. */
export class BattleLogOverlay implements Component, Focusable {
  focused = false;
  /** Exposed for tests and hosts that need the scroll position. */
  readonly scroll: ScrollView;
  private visibleFlag = false;
  /** Index into the newest-first entry list. */
  private index = 0;
  /** Content signature; rebuilding identical lines would reset the viewport. */
  private linesSignature = "";
  private readonly entries: () => readonly BattleCardEntry[];
  private readonly logState: (battleId: string,) => BattleLogState;
  private readonly onOpenBattle: (battleId: string,) => void;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;

  /** @param options - entry source and repaint/viewport hooks */
  constructor(options: BattleLogOverlayOptions,) {
    this.entries = options.entries;
    this.logState = options.logState ?? ((): BattleLogState => ({ status: "not-requested", }));
    this.onOpenBattle = options.onOpenBattle ?? ((): void => {
      /* no fetch owner wired */
    });

    this.requestRender = options.onRequestRender ?? noop;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.scroll = new ScrollView([], { height: 10, scrollbar: true, followTail: false, },);
  }

  /** @returns whether any battle is remembered (the `b` binding guard) */
  hasEntries(): boolean {
    return this.entries().length > 0;
  }

  /** Open on the newest battle; a no-op when nothing is remembered. */
  show(): void {
    if (!this.hasEntries()) { return; }
    if (!this.visibleFlag) {
      this.index = 0;
      this.linesSignature = "";
    }

    this.visibleFlag = true;
    this.requestBattle();
    this.requestRender();
  }

  /** Ask the owner to fetch the current battle's log (one fetch per id). */
  private requestBattle(): void {
    const entry = this.entries()[this.index];
    if (entry) { this.onOpenBattle(entry.battleId,); }
  }

  /** Close the overlay. */
  hide(): void {
    this.visibleFlag = false;
    this.linesSignature = "";
    this.requestRender();
  }

  /** @returns true when the overlay was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** @returns whether the overlay is shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (data === "[" || data === "]") {
      const count = this.entries().length;
      if (count > 1) {
        this.index = (this.index + (data === "]" ? 1 : -1) + count) % count;
        this.linesSignature = "";
        this.requestBattle();
        this.requestRender();
      }

      return;
    }

    const offset = this.scroll.getScrollOffset();
    if (matchesKey(data, "up",)) {
      this.scroll.setScrollOffset(offset - 1,);
    } else if (matchesKey(data, "down",)) {
      this.scroll.setScrollOffset(offset + 1,);
    } else if (matchesKey(data, "pageUp",)) {
      this.scroll.setScrollOffset(offset - 10,);
    } else if (matchesKey(data, "pageDown",)) {
      this.scroll.setScrollOffset(offset + 10,);
    } else if (matchesKey(data, "home",)) {
      this.scroll.scrollToTop();
    } else if (matchesKey(data, "end",)) {
      this.scroll.scrollToBottom();
    } else {
      return;
    }

    this.requestRender();
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    const entries = this.entries();
    const title = tuiT("tui.battleLogTitle",);
    if (entries.length === 0) {
      return renderFramed({ title, rows: [escapeMarkup(tuiT("tui.battleLogEmpty",),),], width, },);
    }

    this.index = Math.min(this.index, entries.length - 1,);
    const entry = entries[this.index]!;
    const inner = Math.max(1, width - 2,);
    const height = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    this.scroll.setHeight(height,);
    this.syncLines(entry, inner,);

    const rounds = entry.summary.rounds > 0 ? ` · ${entry.summary.rounds} rounds` : "";
    const header = `${title} ${this.index + 1} of ${entries.length} · ${battleOutcomeLabel(entry.summary,)}${rounds}`;

    return renderFramed({
      title: header,
      rows: [...this.scroll.render(inner,), `{gray}${escapeMarkup(tuiT("tui.battleLogHint",),)}{/gray}`,],
      width,
    },);
  }

  /** Re-wrap the current battle only when its content or the width changed. */
  private syncLines(entry: BattleCardEntry, inner: number,): void {
    const rows = this.bodyRows(entry,);
    const signature = `${this.index}:${inner}:${entry.battleId}:${rows.join("\n",)}`;
    if (signature === this.linesSignature) { return; }
    this.linesSignature = signature;
    // ScrollView reserves its right column when the content overflows; wrapping
    // to the full inner width made it truncate the last column at narrow widths.
    const contentWidth = Math.max(1, inner - 1,);
    this.scroll.setLines(wrapTaggedLines(rows, contentWidth,).map((line,) => tagsToAnsi(line,)),);
  }

  /** Summary, prose and the full (capped) log. */
  private bodyRows(entry: BattleCardEntry,): string[] {
    const state = this.logState(entry.battleId,);
    const loaded = state.status === "loaded" ? state.payload : undefined;
    // A loaded payload is authoritative; before it, the persisted text card.
    const summary = loaded?.summary ?? entry.summary;
    const rows = summary.lines.map((line,) => escapeMarkup(line.replaceAll("**", "",),));
    if (summary.prose) { rows.push("", escapeMarkup(summary.prose,),); }
    rows.push("",);

    const log = loaded?.battle?.log ?? entry.log;
    if (log.length > 0) {
      rows.push(...formatBattleLogRows(log,),);
    } else if (state.status === "loading") {
      rows.push(`{gray}${escapeMarkup(tuiT("tui.battleLogLoading",),)}{/gray}`,);
    } else if (state.status === "failed") {
      const detail = state.message ? ` (${escapeMarkup(state.message,)})` : "";
      rows.push(`{gray}${escapeMarkup(tuiT("tui.battleLogUnavailable",),)}${detail}{/gray}`,);
    } else {
      rows.push(`{gray}${escapeMarkup(tuiT("tui.battleLogEmpty",),)}{/gray}`,);
    }

    return rows;
  }
}
