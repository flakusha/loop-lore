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

import { toDate, } from "../../utils/date";
import { tagsToAnsi, } from "../ansi";
import { renderFramed, } from "../frame";
import { LOCAL_SERVER_STARTING, } from "../local-server";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { type Component, type Focusable, matchesKey, PiInput, truncateToWidth, } from "../pi";
import {
  type DiscoveredModel,
  enqueueQueueTurn,
  type LedgerRow,
  loadRunDetail,
  loadRuns,
  loadStats,
  loadUsage,
  type PendingEscalation,
  type PendingPermission,
  type PermissionDecision,
  type QueuedTurn,
  type QueueEnqueuePayload,
  type SandboxFilesView,
  saveSettings,
  type SettingsView,
} from "./api";
import { formatEmptyRuns, formatRunDetail, formatRunLine, formatStats, formatUsage, } from "./display";
import {
  emptyEnqueueDraft,
  ENQUEUE_FIELDS,
  type EnqueueField,
  enqueuePromptLabel,
  formatProfilePickerLines,
  isAcceptedEffort,
  resolveProfilePick,
  sortedProfileOptions,
} from "./enqueue-form";
import { PendingEscalations, } from "./escalations";
import { FILES_KEY, HarnessFiles, } from "./harness-files";
import { HarnessLedger, } from "./harness-ledger";
import { HarnessModels, } from "./harness-models";
import { HarnessReports, } from "./harness-reports";
import { HarnessSettings, } from "./harness-settings";
import { HarnessTail, } from "./harness-tail";
import { APPROVE_KEY, DENY_KEY, PendingPermissions, } from "./pending-requests";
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
  loadLedger,
  loadModels,
  loadPendingPermissions,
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

const RUN_LIMIT = 25;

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
  /** Queued harness turns; only `queued` ones can be cancelled. */
  private readonly queue: TurnQueue;
  /** Which canonical field the inline enqueue prompt is collecting, when open. */
  private enqueueField: number | null = null;
  /** Raw typed values; the route owns all validation and authorization. */
  private enqueueDraft: Record<EnqueueField, string> = emptyEnqueueDraft();
  /** Last enqueue refusal, rendered beside the queue block. */
  private enqueueError: string | null = null;
  /** True while an enqueue POST is in flight. */
  private submitting = false;
  /** The shell's existing single-line input, reused without a new UI system. */
  private readonly enqueueInput = new PiInput();
  /** Pending repo-access root-change requests. */
  private readonly escalations: PendingEscalations;
  /** Read-only harness model discovery rows. */
  private readonly models: HarnessModels;
  /** Read-only harness admin settings view. */
  private readonly settings: HarnessSettings;
  /** Raw usage ledger rows, in insertion order. */
  private readonly ledger: HarnessLedger;
  /** Read-only tooling failure reports. */
  private readonly reports: HarnessReports;
  /** Read-only live SSE tail. */
  private readonly tail: HarnessTail;
  /** Read-only one-level sandbox listing of the selected run. */
  private readonly files: HarnessFiles;
  /** Which list owns the Up/Down cursor. */
  private focus:
    | "runs"
    | "pending"
    | "queue"
    | "escalations"
    | "models"
    | "settings"
    | "ledger"
    | "reports"
    | "tail"
    | "files" = "runs";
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
    this.queue = new TurnQueue();
    this.escalations = new PendingEscalations();
    this.models = new HarnessModels();
    this.settings = new HarnessSettings();
    this.ledger = new HarnessLedger();
    this.reports = new HarnessReports();
    this.tail = new HarnessTail(() => this.requestRender());
    this.files = new HarnessFiles(() => this.requestRender());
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

  /** @returns whether the inline enqueue prompt owns the keyboard */
  isEnqueuePromptOpen(): boolean {
    return this.enqueueField !== null;
  }

  /**
   * Keep Esc/`q` inside the prompt instead of letting the shell close the
   * overlay; function keys still belong to the shell.
   * @param _data - raw key data (only the open state matters)
   * @returns true while the enqueue prompt is collecting a field
   */
  capturesInput(_data: string,): boolean {
    return this.visibleFlag && this.enqueueField !== null;
  }

  /** Open the prompt on the first canonical field; one POST per completed form. */
  private startEnqueue(): void {
    if (this.submitting || this.enqueueField !== null) { return; }
    this.enqueueDraft = emptyEnqueueDraft();
    this.enqueueError = null;
    this.enqueueField = 0;
    this.enqueueInput.setValue("",);
    this.enqueueInput.prompt = enqueuePromptLabel(ENQUEUE_FIELDS[0]!,);
  }

  /** Commit one field, then ask for the next or POST the finished body. */
  private commitEnqueueField(): void {
    if (this.enqueueField === null) { return; }
    const field = ENQUEUE_FIELDS[this.enqueueField];
    if (field === undefined) { return; }
    const value = field === "profile"
      ? resolveProfilePick(
        this.enqueueInput.getValue(),
        sortedProfileOptions(this.settings.getView()?.profiles ?? [],),
      )
      : this.enqueueInput.getValue();

    if (field === "effort" && value !== "" && !isAcceptedEffort(value,)) {
      this.enqueueError = "effort must be one of: low, medium, high (or empty)";
      this.enqueueInput.setValue("",);
      return;
    }

    if (field === "priority" && value !== "" && !/^-?\d+$/.test(value,)) {
      this.enqueueError = "priority must be a safe integer (or empty)";
      this.enqueueInput.setValue("",);
      return;
    }

    if (field === "priority" && value !== "" && !Number.isSafeInteger(Number(value,),)) {
      this.enqueueError = "priority must be a safe integer (or empty)";
      this.enqueueInput.setValue("",);
      return;
    }

    if (
      field === "deadline" && value !== "" &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value,) || Number.isNaN(toDate(value,).getTime(),))
    ) {
      this.enqueueError = "deadline must be an ISO date-time (or empty)";
      this.enqueueInput.setValue("",);
      return;
    }

    this.enqueueDraft[field] = value;
    this.enqueueError = null;
    const next = this.enqueueField + 1;
    if (next < ENQUEUE_FIELDS.length) {
      this.enqueueField = next;
      this.enqueueInput.setValue("",);
      this.enqueueInput.prompt = enqueuePromptLabel(ENQUEUE_FIELDS[next]!,);
      return;
    }

    this.enqueueField = null;
    void this.enqueueQueued();
  }

  /** Drop the prompt; a POST already in flight still finishes on its own. */
  private cancelEnqueue(): void {
    this.enqueueField = null;
    this.enqueueInput.setValue("",);
  }

  /**
   * POST the typed fields as the canonical enqueue body and reload the queue.
   * @throws never — a refusal lands on the queue message
   */
  private async enqueueQueued(): Promise<void> {
    if (this.submitting) { return; }
    this.submitting = true;
    const { profile, chatId, actorId, prompt, model, effort, priority, worktreeRef, turnKey, deadline, batchId, } =
      this.enqueueDraft;

    const turn: QueueEnqueuePayload["turns"][number] = { profile, prompt, chatId, actorId, };
    if (model !== "") { turn.model = model; }
    if (effort === "low" || effort === "medium" || effort === "high") { turn.effort = effort; }
    if (priority !== "") { turn.priority = Number(priority,); }
    if (worktreeRef !== "") { turn.worktreeRef = worktreeRef; }
    if (turnKey.trim() !== "") { turn.turnKey = turnKey.trim(); }
    if (deadline.trim() !== "") { turn.deadline = toDate(deadline.trim(),).toISOString(); }
    const payload: QueueEnqueuePayload = { turns: [turn,], };
    if (batchId.trim() !== "") { payload.batchId = batchId.trim(); }

    try {
      const result = await enqueueQueueTurn(payload, this.sessionToken,);
      if (!result.ok) {
        this.enqueueError = result.error;
        return;
      }

      this.enqueueError = null;
      await this.queue.load(this.sessionToken,);
    } finally {
      this.submitting = false;
      this.requestRender();
    }
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const viewport = Math.max(10, this.getViewportRows(),);
    const bodyHeight = Math.max(1, viewport - 3,);
    const listHeight = Math.max(3, Math.trunc(bodyHeight / 2,),);
    this.menu.setHeight(listHeight - 2,); // minus the list's own frame

    const body: string[] = [];
    const inner = Math.max(0, width - 2,);
    body.push(...this.pending.render(inner, this.focus === "pending",),);

    const pendingError = this.failure ? null : this.pending.loadError();
    if (pendingError !== null) {
      body.push(`{red-fg}Pending requests unavailable: ${escapeMarkup(pendingError,)}{/red-fg}`,);
    }

    body.push(...this.queue.render(inner, this.focus === "queue",),);

    const queueError = this.failure ? null : this.queue.loadError();
    if (queueError !== null) {
      body.push(`{red-fg}Turn queue unavailable: ${escapeMarkup(queueError,)}{/red-fg}`,);
    }

    if (this.focus === "queue" && !this.queue.hasItems() && this.enqueueField === null) {
      body.push(`{gray-fg}[${ENQUEUE_KEY}] enqueue a turn{/gray-fg}`,);
    }

    if (this.enqueueField !== null) {
      if (ENQUEUE_FIELDS[this.enqueueField] === "profile") {
        body.push(...formatProfilePickerLines(sortedProfileOptions(this.settings.getView()?.profiles ?? [],),),);
      }

      body.push("", ...this.enqueueInput.render(Math.max(1, inner - 2,),),);
    }

    if (this.enqueueError !== null) {
      body.push(`{red-fg}Enqueue failed: ${escapeMarkup(this.enqueueError,)}{/red-fg}`,);
    }

    body.push(...this.escalations.render(inner, this.focus === "escalations",),);

    const escalationError = this.failure ? null : this.escalations.loadError();
    if (escalationError !== null) {
      body.push(`{red-fg}Escalations unavailable: ${escapeMarkup(escalationError,)}{/red-fg}`,);
    }

    body.push(...this.models.render(inner, this.focus === "models",),);

    const modelsError = this.failure ? null : this.models.loadError();
    if (modelsError !== null) {
      body.push(`{red-fg}Models unavailable: ${escapeMarkup(modelsError,)}{/red-fg}`,);
    }

    body.push(...this.settings.render(inner, this.focus === "settings",),);

    const settingsError = this.failure ? null : this.settings.loadError();
    if (settingsError !== null) {
      body.push(`{red-fg}Settings unavailable: ${escapeMarkup(settingsError,)}{/red-fg}`,);
    }

    if (this.focus === "settings" && this.settings.getView() !== null) {
      body.push(`{gray-fg}[e] enable  [space] ack  [s] save{/gray-fg}`,);
    }

    body.push(...this.ledger.render(inner, this.focus === "ledger",),);

    const ledgerError = this.failure ? null : this.ledger.loadError();
    if (ledgerError !== null) {
      body.push(`{red-fg}Ledger unavailable: ${escapeMarkup(ledgerError,)}{/red-fg}`,);
    }

    body.push(...this.reports.render(inner, this.focus === "reports",),);

    const reportsError = this.failure ? null : this.reports.loadError();
    if (reportsError !== null) {
      body.push(`{red-fg}Reports unavailable: ${escapeMarkup(reportsError,)}{/red-fg}`,);
    }

    body.push(...this.tail.render(inner, this.focus === "tail",),);

    const tailError = this.failure ? null : this.tail.loadError();
    if (tailError !== null) {
      body.push(`{red-fg}Tail unavailable: ${escapeMarkup(tailError,)}{/red-fg}`,);
    }

    body.push(...this.files.render(inner, this.focus === "files",),);

    const filesError = this.failure ? null : this.files.loadError();
    if (filesError !== null) {
      body.push(`{red-fg}Sandbox files unavailable: ${escapeMarkup(filesError,)}{/red-fg}`,);
    }

    if (this.failure) {
      body.push(`{red-fg}${this.failure}{/red-fg}`,);
    } else if (this.rows.length === 0) {
      body.push(formatEmptyRuns(),);
    } else {
      // The run list is a plain menu block; an inner frame would force ANSI
      // rows through a second border pass and invite width drift.
      body.push(`{bold}Runs${this.focus === "runs" ? " ←" : ""}{/bold}`, ...this.menu.render(inner,),);
    }

    for (const line of this.detailLines) {
      body.push(truncateToWidth(line, inner,),);
    }

    for (const line of this.usageLines) {
      body.push(truncateToWidth(line, inner,),);
    }

    while (body.length < bodyHeight) { body.push("",); }

    return renderFramed({ title: "Harness Runs", rows: body, width, color: "cyan", },);
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (this.enqueueField !== null) {
      if (matchesKey(data, "escape",)) { this.cancelEnqueue(); }
      else if (matchesKey(data, "enter",)) {
        this.commitEnqueueField();
      } else {
        this.enqueueInput.handleInput(data,);
      }

      this.requestRender();
      return;
    }

    if (data === "\t" || matchesKey(data, "tab",)) {
      this.focus = this.focus === "runs" ? "pending" : this.focus === "pending"
        ? "queue"
        : this.focus === "queue"
        ? "escalations"
        : this.focus === "escalations"
        ? "models"
        : this.focus === "models"
        ? "settings"
        : this.focus === "settings"
        ? "ledger"
        : this.focus === "ledger"
        ? "reports"
        : this.focus === "reports"
        ? "tail"
        : this.focus === "tail"
        ? "files"
        : "runs";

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
      if (data === ENQUEUE_KEY) { this.startEnqueue(); }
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
      if (this.reports.hasItems()) {
        this.reports.handleInput(data,);
      }
    } else if (this.focus === "tail") {
      if (this.tail.hasItems()) {
        this.tail.handleInput(data,);
      }
    } else if (this.focus === "files") {
      if (this.files.hasView()) {
        this.files.handleInput(data,);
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

    await this.queue.load(this.sessionToken,);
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

    await this.tail.load(this.sessionToken,);
    if (!this.visibleFlag || seq !== this.refreshSeq) {
      this.tail.stop();
      return;
    }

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
   * Save safe harness settings (enabled / profile acknowledgement) via the
   * admin settings endpoint. Never sends `repoAccessEnabled`.
   * @throws never — failures land on the settings block's message
   */
  private async saveHarnessSettings(): Promise<void> {
    if (this.settings.saving() || !this.settings.hasPendingChanges()) { return; }
    this.settings.setSaving(true,);
    this.settings.setSaveError(null,);
    this.requestRender();

    try {
      const built = this.settings.buildPatch();
      // Defense: never send repoAccessEnabled even if a future patch builder leaks it.
      const patch: { enabled?: boolean; acknowledgements?: Record<string, boolean> } = {};
      if (built.enabled !== undefined) { patch.enabled = built.enabled; }
      if (built.acknowledgements !== undefined) { patch.acknowledgements = built.acknowledgements; }
      const result = await saveSettings(patch, this.sessionToken,);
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
      this.detailLines = [tagsToAnsi(`{red-fg}Failed to load detail: ${escapeMarkup(result.error,)}{/red-fg}`,),];
      this.requestRender();
      return;
    }

    this.detailLines = tagsToAnsi(formatRunDetail(result.data,),).split("\n",);
    this.requestRender();
  }
}
