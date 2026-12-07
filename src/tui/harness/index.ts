// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
/**
 * TUI Harness View (pi-tui)
 *
 * Toggleable full-screen overlay: run list/detail, plus operator blocks for
 * permission asks, escalations, the turn queue and harness settings. F3 opens
 * it (refreshing on every open); Tab cycles the Up/Down cursor between panes.
 * `a`/`d` decide the focused ask or escalation, `x` cancels a queued turn,
 * `s` toggles the master switch and `t` toggles ToS acks in Settings, `f`
 * shows the highlighted run's sandbox listing. All writes are admin-gated
 * server-side; refusals render as messages, never as thrown errors.
 */

import { tagsToAnsi, } from "../ansi";
import { renderFramed, } from "../frame";
import { LOCAL_SERVER_STARTING, } from "../local-server";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type Component, type Focusable, matchesKey, truncateToWidth, } from "../pi";
import {
  type Escalation,
  loadRunDetail,
  loadRunFiles,
  loadRuns,
  loadStats,
  loadUsage,
  type PendingPermission,
  type PermissionDecision,
  type QueuedTurn,
} from "./api";
import { formatEmptyRuns, formatRunDetail, formatRunFiles, formatRunLine, formatStats, formatUsage, } from "./display";
import {
  ACK_KEY,
  APPROVE_KEY,
  CANCEL_KEY,
  DENY_KEY,
  Escalations,
  FILES_KEY,
  HarnessSettingsPanel,
  PendingPermissions,
  SETTINGS_KEY,
  TurnQueue,
} from "./pending-requests";
import type { HarnessRunSummary, } from "./types";

/** Build a {@link HarnessView} (kept for the shell's import shape). */
export function createHarnessView(options: HarnessViewOptions = {},): HarnessView {
  return new HarnessView(options,);
}

export {
  cancelQueueTurn,
  decideEscalation,
  decidePermission,
  enqueueTurns,
  loadEscalations,
  loadPendingPermissions,
  loadQueue,
  loadRunDetail,
  loadRunFiles,
  loadRuns,
  loadSettings,
  loadStats,
  loadUsage,
  saveSettings,
} from "./api";
export { formatPendingPermission, } from "./display";
export { formatDuration, formatEmptyRuns, formatRunDetail, formatRunLine, formatStats, formatUsage, } from "./display";
export {
  ACK_KEY,
  APPROVE_KEY,
  CANCEL_KEY,
  DENY_KEY,
  Escalations,
  FILES_KEY,
  HarnessSettingsPanel,
  PendingPermissions,
  SETTINGS_KEY,
  TurnQueue,
} from "./pending-requests";
export type { HarnessRunDetail, HarnessRunSummary, HarnessStats, } from "./types";

const RUN_LIMIT = 25;

type Pane = "runs" | "pending" | "escalations" | "queue" | "settings";

/** Construction options for {@link HarnessView}. */
export interface HarnessViewOptions {
  /** Bearer token for the harness API; omit to run anonymous. */
  sessionToken?: string;
  /** Repaint hook; the shell routes this to the pi-tui renderer. */
  onRequestRender?: () => void;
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
  /** Detail rows (already ANSI-converted, multi-line block). */
  private detailLines: string[] = [];
  /** Unified usage rows, rendered below the run detail. */
  private usageLines: string[] = [];
  /** Rendered in place of the list when loading failed. */
  private failure: string | null = null;
  private runs: HarnessRunSummary[] = [];
  /** The parked permission asks, with the operator's approve/deny keys. */
  private readonly pending: PendingPermissions;
  /** Up/Down target: runs, then the action panes in Tab order. */
  private pane: Pane = "runs";
  private readonly escalations = new Escalations();
  private readonly queue = new TurnQueue();
  private readonly settingsPanel = new HarnessSettingsPanel();
  /** Sandbox listing shown in place of the detail pane for this run. */
  private fileRunId: string | null = null;
  private fileLines: string[] = [];
  private filesError: string | null = null;
  private visibleFlag = false;
  /** Bumped by every refresh so an older load cannot paint over a newer one. */
  private refreshSeq = 0;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;
  private readonly getViewportRows: () => number;
  private readonly whenServerReady: () => Promise<unknown>;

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
    this.pending = new PendingPermissions();
    this.menu = new MenuList({
      rows: () => this.rows,
      onSelect: (index,) => {
        void this.showDetail(index,);
      },
      vi: true,
    },);
  }

  /** @param token - token written at login or cleared at logout */
  setSessionToken(token: string | undefined,): void {
    this.sessionToken = token;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const viewport = Math.max(10, this.getViewportRows(),);
    const bodyHeight = Math.max(1, viewport - 3,);
    const listHeight = Math.max(3, Math.trunc(bodyHeight / 2,),);
    this.menu.setHeight(listHeight - 2,); // minus the list's own frame

    const body: string[] = [];
    const inner = Math.max(0, width - 2,);
    body.push(...this.pending.render(inner, this.pane === "pending",),);

    const pendingError = this.failure ? null : this.pending.loadError();
    if (pendingError !== null) {
      body.push(`{red-fg}Pending requests unavailable: ${escapeMarkup(pendingError,)}{/red-fg}`,);
    }

    if (this.pane === "escalations") {
      body.push(...this.escalations.render(inner, true,),);
    } else if (this.pane === "queue") {
      body.push(...this.queue.render(inner, true,),);
    } else if (this.pane === "settings") {
      body.push(...this.settingsPanel.render(inner, true,),);
    }

    if (this.failure) {
      body.push(`{red-fg}${this.failure}{/red-fg}`,);
    } else if (this.rows.length === 0) {
      body.push(formatEmptyRuns(),);
    } else {
      // The run list is a plain menu block; an inner frame would force ANSI
      // rows through a second border pass and invite width drift.
      body.push(`{bold}Runs${this.pane === "runs" ? " ←" : ""}{/bold}`, ...this.menu.render(inner,),);
    }

    const run = this.runs[this.menu.getCursor()];
    if (this.fileRunId !== null && run !== undefined && this.fileRunId === run.runId) {
      body.push(...this.fileLines.map((line,) => truncateToWidth(line, inner,)),);
      if (this.filesError !== null) {
        body.push(`{red-fg}Files unavailable: ${escapeMarkup(this.filesError,)}{/red-fg}`,);
      }
    } else {
      for (const line of this.detailLines) {
        body.push(truncateToWidth(line, inner,),);
      }
    }

    for (const line of this.usageLines) {
      body.push(truncateToWidth(line, inner,),);
    }

    body.push("{gray-fg}[Tab] panes  [f] run files{/gray-fg}",);

    while (body.length < bodyHeight) { body.push("",); }

    return renderFramed({ title: "Harness Runs", rows: body, width, color: "cyan", },);
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (data === "\t" || matchesKey(data, "tab",)) {
      const panes: readonly Pane[] = ["runs", "pending", "escalations", "queue", "settings",];
      this.pane = panes[(panes.indexOf(this.pane,) + 1) % panes.length]!;
      this.requestRender();
      return;
    }

    if (data === FILES_KEY && this.pane === "runs") {
      void this.showFiles();
      return;
    }

    if (this.pane === "pending" && this.pending.hasItems()) {
      if (data === APPROVE_KEY || data === DENY_KEY) {
        void this.decidePending(data === APPROVE_KEY ? "approve" : "deny",);
        return;
      }

      this.pending.handleInput(data,);
    } else if (this.pane === "escalations") {
      if (data === APPROVE_KEY || data === DENY_KEY) {
        void this.decideEscalation(data === APPROVE_KEY ? "approve" : "deny",);
        return;
      }

      this.escalations.handleInput(data,);
    } else if (this.pane === "queue") {
      if (data === CANCEL_KEY) {
        void this.cancelTurn();
        return;
      }

      this.queue.handleInput(data,);
    } else if (this.pane === "settings") {
      if (data === SETTINGS_KEY) {
        void this.settingsPanel.toggleEnabled(this.sessionToken,);
        return;
      }

      if (data === ACK_KEY) {
        void this.settingsPanel.toggleAck(this.sessionToken,);
        return;
      }

      this.settingsPanel.handleInput(data,);
    } else {
      this.menu.handleInput(data,);
    }

    this.requestRender();

    this.requestRender();
  }

  /** Show the overlay. */
  show(): void {
    this.visibleFlag = true;
    this.requestRender();
  }

  /** Hide the overlay. */
  hide(): void {
    this.visibleFlag = false;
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
    this.requestRender();
    await this.whenServerReady();
    const seq = ++this.refreshSeq;
    if (!this.visibleFlag) { return; }

    await this.pending.load(this.sessionToken,);
    await this.escalations.load(this.sessionToken,);
    await this.queue.load(this.sessionToken,);
    await this.settingsPanel.load(this.sessionToken,);

    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    this.fileRunId = null;
    this.fileLines = [];
    this.filesError = null;

    const usage = await loadUsage(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
    this.usageLines = usage.ok ? tagsToAnsi(formatUsage(usage.data.items ?? [],),).split("\n",) : [];

    const result = await loadRuns(RUN_LIMIT, this.sessionToken,);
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

    if (this.runs.length > 0) {
      void this.showDetail(0, seq,);
    } else {
      const stats = await loadStats(this.sessionToken,);
      if (!this.visibleFlag || seq !== this.refreshSeq) { return; }
      if (stats.ok && stats.data) {
        this.detailLines = tagsToAnsi(formatStats(stats.data,),).split("\n",);
        this.requestRender();
      }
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

  /** @returns the currently focused pane */
  getPane(): Pane {
    return this.pane;
  }

  /** @returns the parked escalation requests, oldest first */
  getEscalations(): readonly Escalation[] {
    return this.escalations.getItems();
  }

  /** @returns the listed turn queue rows, newest first */
  getTurnQueue(): readonly QueuedTurn[] {
    return this.queue.getItems();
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
   * Cancel the highlighted queued turn, then re-render.
   * @throws never — a refusal lands on the queue block's message
   */
  private async cancelTurn(): Promise<void> {
    await this.queue.cancel(this.sessionToken,);
    this.requestRender();
  }

  /**
   * Show (or hide) the highlighted run's sandbox listing in the detail pane.
   * Only names are rendered: no file contents and no prompts travel to a pane
   * where an operator could paste them into a chat by accident.
   * @throws never — a failure lands on the files pane
   */
  private async showFiles(): Promise<void> {
    const run = this.runs[this.menu.getCursor()];
    if (!run) { return; }

    if (this.fileRunId === run.runId) {
      this.fileRunId = null;
      this.fileLines = [];
      this.filesError = null;
      this.requestRender();
      return;
    }

    const seq = this.refreshSeq;
    const result = await loadRunFiles(run.runId, "", this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) { return; }

    this.fileRunId = run.runId;
    if (!result.ok) {
      this.fileLines = [];
      this.filesError = result.error;
    } else {
      this.fileLines = tagsToAnsi(formatRunFiles(result.data,),).split("\n",);
      this.filesError = null;
    }

    this.requestRender();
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
    this.fileRunId = null;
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
      this.detailLines = [tagsToAnsi(`{red-fg}Failed to load detail: ${result.error}{/red-fg}`,),];
      this.requestRender();
      return;
    }

    this.detailLines = tagsToAnsi(formatRunDetail(result.data,),).split("\n",);
    this.requestRender();
  }
}
