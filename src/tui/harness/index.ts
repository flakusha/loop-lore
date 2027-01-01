// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 760
/**
 * TUI Harness View (pi-tui)
 *
 * Toggleable full-screen overlay showing recent harness agent runs: run list
 * on top, detail below. F3 toggles it (the shell refreshes on every open);
 * Up/Down navigate runs, Enter reloads the detail. Pure HTTP client — zero
 * business logic.
 *
 * A "Pending requests" block sits above the runs when the harness parked
 * permission asks (`a` approve / `d` deny); a "Turn queue" block lists queued
 * harness turns (`n` enqueues one, `x` cancels a queued one, `p` bumps a queued turn's\n * priority, `X` interrupts a running one). Tab cycles the Up/Down cursor
 * through runs, pending asks, the turn queue, escalations, read-only models,
 * the read-only admin settings view, the raw usage ledger and the selected
 * run's read-only sandbox files (`f`, Enter drills in, Backspace goes up).
 */

import { clampHarnessRunsLimit, } from "../../config/sections/tui";
import { renderFramed, } from "../frame";
import { LOCAL_SERVER_STARTING, } from "../local-server";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type Component, type Focusable, matchesKey, PiInput, } from "../pi";
import {
  type DiscoveredModel,
  enqueueQueueTurn,
  type GradingRunRow,
  type HarnessQueueFilters,
  type HarnessRunFilters,
  type LedgerRow,
  loadRunDetail,
  loadRuns,
  loadStats,
  loadUsage,
  type PendingEscalation,
  type PendingPermission,
  type PermissionDecision,
  type QueuedTurn,
  type SandboxFilesView,
  saveSettings,
  type SettingsView,
} from "./api";
import { formatEmptyRuns, formatRunDetail, formatRunLine, formatStats, formatUsage, } from "./display";
import { EnqueuePrompt, } from "./enqueue-prompt";
import { PendingEscalations, } from "./escalations";
import { formatFilterPairs, parseQueueFilters, parseRunFilters, } from "./filters";
import { FILES_KEY, HarnessFiles, } from "./harness-files";
import { HarnessGrading, } from "./harness-grading";
import { HarnessLedger, } from "./harness-ledger";
import { HarnessModels, } from "./harness-models";
import { HarnessReports, } from "./harness-reports";
import { HarnessSettings, } from "./harness-settings";
import { HarnessTail, } from "./harness-tail";
import { PANE_HINTS, PANE_LABELS, PANE_ORDER, type PaneFocus, } from "./panes";
import { APPROVE_KEY, DENY_KEY, PendingPermissions, } from "./pending-requests";
import { HarnessProjects, } from "./projects";
import { CANCEL_KEY, ENQUEUE_KEY, INTERRUPT_KEY, PRIORITY_KEY, TurnQueue, } from "./turn-queue";
import type { HarnessRunSummary, } from "./types";

/** Build a {@link HarnessView} (kept for the shell's import shape). */
export function createHarnessView(options: HarnessViewOptions = {},): HarnessView {
  return new HarnessView(options,);
}

export {
  cancelQueueTurn,
  decideEscalation,
  decidePermission,
  loadEscalations,
  loadGradingRuns,
  loadLedger,
  loadModels,
  loadPendingPermissions,
  loadProjects,
  loadQueue,
  loadReports,
  loadRunDetail,
  loadRuns,
  loadSandboxFiles,
  loadSettings,
  loadStats,
  loadUsage,
} from "./api";
export { formatPendingPermission, } from "./display";
export { formatDuration, formatEmptyRuns, formatRunDetail, formatRunLine, formatStats, formatUsage, } from "./display";
export { FILES_KEY, } from "./harness-files";
export { APPROVE_KEY, DENY_KEY, } from "./pending-requests";
export {
  CANCEL_KEY,
  ENQUEUE_KEY,
  formatQueueStatusLine,
  groupQueuedTurnsByChat,
  INTERRUPT_KEY,
  PRIORITY_KEY,
} from "./turn-queue";
export type { HarnessRunDetail, HarnessRunSummary, HarnessStats, } from "./types";
const SHELL_KEYS = ["f1", "f2", "f3", "f5", "f6", "f7", "f8",] as const;
/** Inline prompts the overlay can open over the pane body. */
type PromptMode = "run-filter" | "queue-filter" | "priority";

/** Construction options for {@link HarnessView}. */
export interface HarnessViewOptions {
  /** Bearer token for the harness API; omit to run anonymous. */
  sessionToken?: string;
  /** Repaint hook; the shell routes this to the pi-tui renderer. */
  onRequestRender?: () => void;
  /** Recent runs to request (`tui.harnessRunsLimit`); default and bounds live in the tui config section. */
  runsLimit?: number;
  /** Terminal row count source (the shell passes `tui.terminal.rows`). */
  getViewportRows?: () => number;
  /** Resolves when the bounded local-server boot settles. */
  whenServerReady?: () => Promise<unknown>;
}

/** */
export class HarnessView implements Component, Focusable {
  focused = false;
  private sessionToken: string | undefined;
  private rows: string[] = [];
  /** Detail rows (tagged markup, converted at render time). */
  private detailLines: string[] = [];
  /** Unified usage rows (tagged markup), converted at render time. */
  private usageLines: string[] = [];
  /** Rendered in place of the list when loading failed. */
  private failure: string | null = null;
  private runs: HarnessRunSummary[] = [];
  /** The parked permission asks, with the operator's approve/deny keys. */
  private readonly pending: PendingPermissions;
  /** Queued harness turns; only `queued` ones can be cancelled. */
  private readonly queue: TurnQueue;
  /** Inline enqueue form shared with the queue pane. */
  private readonly enqueuePrompt = new EnqueuePrompt({
    profiles: () => this.settings.getView()?.profiles ?? [],
    sessionToken: () => this.sessionToken,
    requestRender: () => this.requestRender(),
    post: (payload,) => enqueueQueueTurn(payload, this.sessionToken,),
    reloadQueue: () => this.queue.load(this.sessionToken, this.queueFilters,),
  },); /** Stats block, loaded on every refresh whether or not runs exist. */
  private statsLines: string[] = [];
  /** Server-side run filters, editable from the runs pane. */
  private runFilters: HarnessRunFilters = {};
  /** Server-side queue filters, editable from the queue pane. */
  private queueFilters: HarnessQueueFilters = {};
  /** Inline prompt for filters or exact priority, when open. */
  private promptMode: PromptMode | null = null;
  private readonly promptInput = new PiInput();
  private promptError: string | null = null;
  /** Pending repo-access root-change requests. */
  private readonly escalations: PendingEscalations;
  /** Read-only harness model discovery rows. */
  private readonly models: HarnessModels;
  /** Read-only harness admin settings view. */
  private readonly settings: HarnessSettings;
  /** Raw usage ledger rows, in insertion order. */
  private readonly ledger: HarnessLedger;
  /** Read-only shadow-grading run summaries. */
  private readonly grading: HarnessGrading;
  /** Read-only tooling failure reports. */
  private readonly reports: HarnessReports;
  /** Read-only live SSE tail. */
  private readonly tail: HarnessTail;
  /** Read-only one-level sandbox listing of the selected run. */
  private readonly files: HarnessFiles;
  /** Read-only scoped project summaries. */
  private readonly projects: HarnessProjects;
  /** Which list owns the Up/Down cursor. */
  private focus: PaneFocus = "runs";
  private visibleFlag = false;
  /** Bumped by every refresh so an older load cannot paint over a newer one. */
  private refreshSeq = 0;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;
  private readonly whenServerReady: () => Promise<unknown>;
  private readonly runsLimit: number;

  /**
   * @param options - bearer token and repaint hooks
   */
  constructor(options: HarnessViewOptions = {},) {
    this.sessionToken = options.sessionToken === "" ? undefined : options.sessionToken;
    this.requestRender = options.onRequestRender ?? ((): void => {
      /* no host wired: tests read render() directly */
    });

    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
    this.whenServerReady = options.whenServerReady ?? (async (): Promise<void> => undefined);
    this.runsLimit = clampHarnessRunsLimit(options.runsLimit,);
    this.pending = new PendingPermissions();
    this.queue = new TurnQueue();
    this.escalations = new PendingEscalations();
    this.models = new HarnessModels();
    this.settings = new HarnessSettings(() => this.requestRender());
    this.ledger = new HarnessLedger();
    this.grading = new HarnessGrading();
    this.reports = new HarnessReports(() => this.requestRender());
    this.tail = new HarnessTail(() => this.requestRender());
    this.files = new HarnessFiles(() => this.requestRender());
    this.projects = new HarnessProjects();
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: (index,) => {
        void this.showDetail(index,);
      },
      vi: true,
      filterable: true,
    },);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @returns whether the inline enqueue prompt owns the keyboard */
  isEnqueuePromptOpen(): boolean {
    return this.enqueuePrompt.isOpen();
  }

  /** @returns true while the runs `/` filter owns the keyboard (typing surface). */
  isTyping(): boolean {
    return this.visibleFlag && this.focus === "runs" && this.menu.isFiltering();
  }

  /**
   * Keep Esc/`q` inside the prompt instead of letting the shell close the
   * overlay; function keys still belong to the shell.
   * @param data - raw key data
   * @returns true while a prompt or filter is collecting input
   */
  capturesInput(data: string,): boolean {
    if (!this.visibleFlag) { return false; }
    if (this.enqueuePrompt.isOpen() || this.promptMode !== null) { return true; }
    if (this.isTyping()) {
      return !SHELL_KEYS.some((key,) => matchesKey(data, key,)) && !matchesKey(data, "ctrl+c",);
    }

    if (this.focus !== "settings" || !this.settings.isProfileFormOpen()) { return false; }
    return !matchesKey(data, "ctrl+c",) && !SHELL_KEYS.some((key,) => matchesKey(data, key,));
  }

  /** @param width */
  render(width: number,): readonly string[] {
    this.ensureVisibleFocus();
    const viewport = Math.max(10, this.getViewportRows(),);
    const bodyHeight = Math.max(1, viewport - 3,);
    const listHeight = Math.max(3, Math.trunc(bodyHeight / 2,),);
    this.menu.setHeight(Math.max(1, listHeight - 2,),); // minus the list's own frame

    const inner = Math.max(0, width - 2,);
    const body: string[] = [
      `{bold}${PANE_LABELS[this.focus]}{/bold}  {gray-fg}${PANE_HINTS[this.focus]}{/gray-fg}`,
    ];

    const room = Math.max(0, bodyHeight - 1,);
    body.push(...this.renderFocusedPane(inner,).slice(0, room,),);
    while (body.length < bodyHeight) { body.push("",); }

    return renderFramed({ title: "Harness Runs", rows: body.slice(0, bodyHeight,), width, color: "cyan", },);
  }

  /** @returns whether a pane has content (or an error) to show */
  private paneVisible(pane: PaneFocus,): boolean {
    switch (pane) {
      case "runs":
        return true;
      case "pending":
        return this.pending.hasItems() || (!this.failure && this.pending.loadError() !== null);
      case "queue":
        // The enqueue prompt is reachable here even while the queue is empty.
        return true;
      case "escalations":
        return this.escalations.hasItems() || (!this.failure && this.escalations.loadError() !== null);
      case "models":
        return this.models.hasItems() || (!this.failure && this.models.loadError() !== null);
      case "settings":
        return this.settings.getView() !== null || (!this.failure && this.settings.loadError() !== null);
      case "ledger":
        return this.ledger.hasItems() || (!this.failure && this.ledger.loadError() !== null);
      case "reports":
        return this.reports.hasItems() || this.reports.hasFilters() ||
          (!this.failure && this.reports.loadError() !== null);
      case "grading":
        return this.grading.hasItems() || (!this.failure && this.grading.loadError() !== null);
      case "tail":
        return this.tail.hasContent();
      case "files":
        return this.files.hasView() || (!this.failure && this.files.loadError() !== null);
      case "projects":
        return this.projects.hasItems() || this.projects.isUnavailable() ||
          (!this.failure && this.projects.loadError() !== null);
    }
  }

  /** @returns the panes Tab may land on, in canonical order */
  private visiblePanes(): PaneFocus[] {
    return PANE_ORDER.filter((pane,) => this.paneVisible(pane,));
  }

  /** Keep focus on a pane that actually has something to show. */
  private ensureVisibleFocus(): void {
    if (this.paneVisible(this.focus,)) { return; }
    this.focus = this.visiblePanes()[0] ?? "runs";
  }

  /** Render only the focused pane so the body can never overflow the frame. */
  private renderFocusedPane(inner: number,): string[] {
    const lines: string[] = [];
    switch (this.focus) {
      case "pending": {
        lines.push(...this.pending.render(inner, true,),);
        const err = this.failure ? null : this.pending.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Pending requests unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "queue": {
        lines.push(...this.queue.render(inner, true,),);
        const err = this.failure ? null : this.queue.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Turn queue unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        if (!this.queue.hasItems() && !this.enqueuePrompt.isOpen()) {
          lines.push(`{gray-fg}[${ENQUEUE_KEY}] enqueue a turn{/gray-fg}`,);
        }

        lines.push(...this.enqueuePrompt.render(inner,),);
        if (this.promptMode === "queue-filter" || this.promptMode === "priority") {
          lines.push(...this.renderPrompt(inner,),);
        }

        break;
      }

      case "escalations": {
        lines.push(...this.escalations.render(inner, true,),);
        const err = this.failure ? null : this.escalations.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Escalations unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "models": {
        lines.push(...this.models.render(inner, true,),);
        const err = this.failure ? null : this.models.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Models unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "settings": {
        lines.push(...this.settings.render(inner, true,),);
        const err = this.failure ? null : this.settings.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Settings unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "ledger": {
        lines.push(...this.ledger.render(inner, true,),);
        const err = this.failure ? null : this.ledger.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Ledger unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "reports": {
        lines.push(...this.reports.render(inner, true,),);
        const err = this.failure ? null : this.reports.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Reports unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "grading": {
        lines.push(...this.grading.render(inner, true,),);
        const err = this.failure ? null : this.grading.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Grading unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "tail": {
        lines.push(...this.tail.render(inner, true,),);
        const err = this.failure ? null : this.tail.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Tail unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "files": {
        lines.push(...this.files.render(inner, true,),);
        const err = this.failure ? null : this.files.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Sandbox files unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "projects": {
        lines.push(...this.projects.render(inner, true,),);
        const err = this.failure ? null : this.projects.loadError();
        if (err !== null) {
          lines.push(`{red-fg}Projects unavailable: ${escapeMarkup(err,)}{/red-fg}`,);
        }

        break;
      }

      case "runs": {
        if (this.failure) {
          lines.push(`{red-fg}${this.failure}{/red-fg}`,);
        } else if (this.rows.length === 0) {
          lines.push(formatEmptyRuns(),);
        } else {
          // The run list is a plain menu block; an inner frame would force ANSI
          // rows through a second border pass and invite width drift.
          lines.push(`{bold}Runs ←{/bold}`, ...this.menu.render(inner,),);
        }

        lines.push(...this.detailLines, ...this.usageLines, ...this.statsLines,);
        if (this.promptMode === "run-filter") { lines.push(...this.renderPrompt(inner,),); }
        break;
      }
    }

    return lines;
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }
    this.ensureVisibleFocus();

    if (this.enqueuePrompt.handleInput(data,)) {
      this.requestRender();
      return;
    }

    if (this.isTyping()) {
      this.menu.handleInput(data,);
      this.requestRender();
      return;
    }

    if (this.promptMode !== null) {
      if (matchesKey(data, "escape",)) {
        this.promptMode = null;
        this.promptError = null;
      } else if (matchesKey(data, "enter",)) {
        void this.commitPrompt();
      } else {
        this.promptInput.handleInput(data,);
      }

      this.requestRender();
      return;
    }

    if (data === "\t" || matchesKey(data, "tab",)) {
      const panes = this.visiblePanes();
      const index = panes.indexOf(this.focus,);
      this.focus = panes[index < 0 ? 0 : (index + 1) % panes.length] ?? "runs";
      this.requestRender();
      return;
    }

    if (this.focus === "pending") {
      if (this.pending.hasItems()) {
        if (data === APPROVE_KEY || data === DENY_KEY) {
          void this.decidePending(data === APPROVE_KEY ? "approve" : "deny",);
          return;
        }

        this.pending.handleInput(data,);
      }
    } else if (this.focus === "queue") {
      if (data === ENQUEUE_KEY) { this.enqueuePrompt.start(); }
      else if (data === "/") { this.startPrompt("queue-filter",); }
      else if (data === "P") { this.startPrompt("priority",); }
      else if (this.queue.hasItems()) {
        if (data === CANCEL_KEY) {
          void this.cancelQueued();
          return;
        }

        if (data === PRIORITY_KEY) {
          void this.bumpQueuedPriority();
          return;
        }

        if (data === INTERRUPT_KEY) {
          void this.interruptQueued();
          return;
        }

        this.queue.handleInput(data,);
      }
    } else if (this.focus === "escalations") {
      if (this.escalations.hasItems()) {
        if (data === APPROVE_KEY || data === DENY_KEY) {
          void this.decideEscalation(data === APPROVE_KEY ? "approve" : "deny",);
          return;
        }

        this.escalations.handleInput(data,);
      }
    } else if (this.focus === "models") {
      if (this.models.hasItems()) {
        this.models.handleInput(data,);
      }
    } else if (this.focus === "settings") {
      if (this.settings.isProfileFormOpen()) {
        this.settings.handleInput(data,);
        this.requestRender();
        return;
      }

      if (this.settings.awaitingSaveConfirm()) {
        if (data === "y") {
          this.settings.cancelSaveConfirm();
          void this.saveHarnessSettings();
        } else if (data === "n") {
          this.settings.cancelSaveConfirm();
          this.requestRender();
        }

        return;
      }

      if (data === "e") {
        this.settings.toggleEnabled();
        this.requestRender();
        return;
      }

      if (data === " " || matchesKey(data, "enter",)) {
        this.settings.toggleSelectedAck();
        this.requestRender();
        return;
      }

      if (data === "s") {
        if (this.settings.beginSaveConfirm()) { this.requestRender(); }

        return;
      }

      this.settings.handleInput(data,);
    } else if (this.focus === "ledger") {
      if (this.ledger.hasItems()) {
        this.ledger.handleInput(data,);
      }
    } else if (this.focus === "reports") {
      if (this.reports.hasItems() || this.reports.hasFilters()) {
        this.reports.handleInput(data,);
      }
    } else if (this.focus === "grading") {
      if (this.grading.hasItems()) {
        this.grading.handleInput(data,);
      }
    } else if (this.focus === "tail") {
      if (this.tail.hasItems()) {
        this.tail.handleInput(data,);
      }
    } else if (this.focus === "files") {
      if (this.files.hasView()) {
        this.files.handleInput(data,);
      }
    } else if (this.focus === "projects") {
      if (this.projects.hasItems() || this.projects.isUnavailable()) {
        this.projects.handleInput(data,);
      }
    } else if (this.focus === "runs") {
      const run = this.runs[this.menu.getCursor()];
      if (data === FILES_KEY && run !== undefined) {
        void this.files.load(this.sessionToken, run.runId, "",);
        this.focus = "files";
      } else {
        this.menu.handleInput(data,);
      }
    } else {
      this.menu.handleInput(data,);
    }

    this.requestRender();
  }

  /** Show the overlay. */
  show(): void {
    this.visibleFlag = true;
    this.menu.resetCursor();
    this.requestRender();
  }

  /** Hide the overlay. */
  hide(): void {
    this.visibleFlag = false;
    this.tail.stop();
    this.requestRender();
  }

  /** Toggle overlay visibility; opening refreshes the run list. */
  toggle(): void {
    if (this.visibleFlag) {
      this.hide();
    } else {
      this.show();
      void this.refresh();
    }
  }

  /**
   * Close the panel if it is open. The app calls this from its global Esc/q/Ctrl-C
   * handler so an open harness swallows the key instead of quitting the process
   * — the same shape `ChatPicker` and `ModelsOverlay` already expose.
   * @returns true when the panel was visible and has now been hidden
   */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** @returns whether the overlay is currently shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Reload the run list (and the first run's detail, or the stats line). */
  async refresh(): Promise<void> {
    this.failure = LOCAL_SERVER_STARTING;
    this.tail.stop();
    this.requestRender();
    await this.whenServerReady();
    const seq = ++this.refreshSeq;
    if (!this.visibleFlag) {
      this.tail.stop();
      return;
    }

    await this.pending.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.queue.load(this.sessionToken, this.queueFilters,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.escalations.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.models.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.settings.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.ledger.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.reports.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.projects.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    await this.tail.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) {
      this.tail.stop();
      return;
    }

    const usage = await loadUsage(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    this.usageLines = usage.ok ? formatUsage(usage.data.items ?? [],).split("\n",) : [];

    const result = await loadRuns(this.runsLimit, this.sessionToken, this.runFilters,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    if (!result.ok) {
      this.runs = [];
      this.rows = [];
      this.menu.resetCursor();
      this.failure = result.error;
      this.detailLines = [];
      this.requestRender();
      return;
    }

    this.failure = null;
    this.runs = result.data.items;
    this.menu.resetCursor();
    this.renderList();

    // Stats are always served, so load them even when runs exist: the detail
    // pane used to hide them behind an empty run list.
    const stats = await loadStats(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    this.statsLines = stats.ok && stats.data ? formatStats(stats.data,).split("\n",) : [];

    await this.grading.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    if (this.runs.length > 0) {
      void this.showDetail(0, seq,);
    } else {
      this.requestRender();
    }
  }

  /** @returns the loaded run summaries */
  getRuns(): HarnessRunSummary[] {
    return this.runs;
  }

  /** @returns the parked permission asks, oldest first */
  getPending(): readonly PendingPermission[] {
    return this.pending.getItems();
  }

  /** @returns the listed harness turns, newest first */
  getQueue(): readonly QueuedTurn[] {
    return this.queue.getItems();
  }

  /** @returns the pending repo-access requests, oldest first */
  getEscalations(): readonly PendingEscalation[] {
    return this.escalations.getItems();
  }

  /** @returns the discovered harness models, profiles in preference order */
  getModels(): readonly DiscoveredModel[] {
    return this.models.getItems();
  }

  /** @returns the read-only settings view, or null when unavailable */
  getSettings(): SettingsView | null {
    return this.settings.getView();
  }

  /** @returns the raw ledger rows, in insertion order */
  getLedger(): readonly LedgerRow[] {
    return this.ledger.getItems();
  }

  /** @returns the loaded shadow-grading run rows */
  getGrading(): readonly GradingRunRow[] {
    return this.grading.getItems();
  }

  /** @returns the loaded tooling report rows */
  getReports(): readonly import("./api").ReportRow[] {
    return this.reports.getItems();
  }

  /** @returns buffered SSE tail lines */
  getTail(): readonly string[] {
    return this.tail.getItems();
  }

  /** @returns the selected run's current sandbox listing, or null */
  getFilesView(): SandboxFilesView | null {
    return this.files.getView();
  }

  /** @returns the loaded scoped project summaries */
  getProjects(): readonly import("./api").ProjectSummary[] {
    return this.projects.getItems();
  }

  /** @returns the highlighted row index */
  getCursor(): number {
    return this.menu.getCursor();
  }

  /**
   * Approve or deny the highlighted pending ask, then re-render.
   * @param decision - `approve` or `deny`
   * @throws never — a failed decision lands on the pending block's message
   */
  private async decidePending(decision: PermissionDecision,): Promise<void> {
    if (!this.pending.hasItems()) { return; }

    await this.pending.decide(decision, this.sessionToken,);
    this.requestRender();
  }

  /**
   * Cancel the highlighted queued turn, then re-render.
   * @throws never — a refusal lands on the queue block's message
   */
  private async cancelQueued(): Promise<void> {
    await this.queue.cancel(this.sessionToken,);
    this.requestRender();
  }

  /**
   * Bump the highlighted queued turn's priority, then re-render.
   * @throws never — a refusal lands on the queue block's message
   */
  private async bumpQueuedPriority(): Promise<void> {
    await this.queue.bumpPriority(this.sessionToken,);
    this.requestRender();
  }

  /**
   * Interrupt the highlighted running turn, then re-render.
   * @throws never — a refusal lands on the queue block's message
   */
  private async interruptQueued(): Promise<void> {
    await this.queue.interrupt(this.sessionToken,);
    this.requestRender();
  }

  /**
   * Approve or deny the highlighted escalation, then re-render.
   * @param decision - `approve` or `deny`
   * @throws never — a refusal lands on the escalation block's message
   */
  private async decideEscalation(decision: PermissionDecision,): Promise<void> {
    if (!this.escalations.hasItems()) { return; }

    await this.escalations.decide(decision, this.sessionToken,);
    this.requestRender();
  }

  /**
   * Save the settings draft (enabled / profile acknowledgements / the
   * DANGEROUS repo-access switch, which is only sent when the operator
   * changed it) via the admin settings endpoint.
   * @throws never — failures land on the settings block's message
   */
  private async saveHarnessSettings(): Promise<void> {
    if (this.settings.saving() || !this.settings.hasPendingChanges()) { return; }
    this.settings.setSaving(true,);
    this.settings.setSaveError(null,);
    this.requestRender();

    try {
      const result = await saveSettings(this.settings.buildPatch(), this.sessionToken,);
      if (result.ok) {
        this.settings.markSaved(result.data,);
      } else {
        this.settings.setSaveError(result.error,);
      }
    } finally {
      this.settings.setSaving(false,);
      this.requestRender();
    }
  }

  /** Open the inline filter/priority prompt pre-filled with the current value. */
  private startPrompt(mode: PromptMode,): void {
    this.promptMode = mode;
    this.promptError = null;
    if (mode === "run-filter") {
      this.promptInput.setValue(formatFilterPairs({ ...this.runFilters, },),);
      this.promptInput.prompt = "run filters key=value...: ";
    } else if (mode === "queue-filter") {
      this.promptInput.setValue(formatFilterPairs({ ...this.queueFilters, },),);
      this.promptInput.prompt = "queue filters key=value...: ";
    } else {
      this.promptInput.setValue(String(this.queue.highlighted()?.priority ?? "",),);
      this.promptInput.prompt = "exact priority: ";
    }
  }

  /** Parse and apply the open prompt, then reload the affected list. */
  private async commitPrompt(): Promise<void> {
    const mode = this.promptMode;
    const raw = this.promptInput.getValue().trim();
    this.promptMode = null;
    this.promptError = null;
    try {
      if (mode === "run-filter") {
        this.runFilters = parseRunFilters(raw,);
        await this.refresh();
      } else if (mode === "queue-filter") {
        this.queueFilters = parseQueueFilters(raw,);
        await this.queue.load(this.sessionToken, this.queueFilters,);
      } else if (mode === "priority") {
        if (!/^-?\d+$/.test(raw,) || !Number.isSafeInteger(Number(raw,),)) {
          throw new Error("priority must be a safe integer",);
        }

        await this.queue.setPriority(this.sessionToken, Number(raw,),);
      }
    } catch (error) {
      this.promptError = error instanceof Error ? error.message : String(error,);
    }

    this.requestRender();
  }

  /** @param inner - inner frame width */
  private renderPrompt(inner: number,): string[] {
    const rows = ["", ...this.promptInput.render(Math.max(1, inner - 2,),),];
    if (this.promptError !== null) {
      rows.push(`{red-fg}${escapeMarkup(this.promptError,)}{/red-fg}`,);
    }

    return rows;
  }

  private renderList(): void {
    if (this.runs.length === 0) {
      this.rows = [];
      return;
    }

    this.rows = this.runs.map((run,) => formatRunLine(run,));
  }

  /**
   * Load one run's detail into the bottom pane.
   * @param index - run row to load
   * @param seq - refresh generation this detail belongs to
   * @throws never — failures land on the detail pane
   */
  private async showDetail(index: number, seq = this.refreshSeq,): Promise<void> {
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    if (this.runs.length === 0) {
      this.detailLines = [];
      this.requestRender();
      return;
    }

    const run = this.runs[index];
    if (!run) { return; }

    const result = await loadRunDetail(run.runId, this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    if (!result.ok) {
      this.detailLines = [`{red-fg}Failed to load detail: ${escapeMarkup(result.error,)}{/red-fg}`,];
      this.requestRender();
      return;
    }

    this.detailLines = formatRunDetail(result.data,).split("\n",);
    this.requestRender();
  }
}
