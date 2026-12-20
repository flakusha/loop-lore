// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * admin-harness-queue-model.ts — pure queue-panel helpers.
 *
 * Split out of admin-harness-queue.ts for the file-size gate: row flattening,
 * formatters, per-row guards and priority parsing, with no Alpine state.
 * admin-harness-queue.ts re-exports them, so consumers keep importing there.
 */
import { type Static, } from "@sinclair/typebox";
import {
  HarnessQueuedTurnSchema,
  type HarnessQueueOccupancy,
  type HarnessSettingsView,
} from "./admin-harness-schema";
import { t, } from "./i18n";

/** One turn row from `GET /api/v1/harness/queue` (the canonical shape, flattened). */
export interface HarnessQueueTurn {
  id: string;
  batchId: string;
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  createdAt: string;
  /** Stored scheduling priority from the server (higher claims first). */
  priority: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  /** The dispatch refusal vocabulary (`harness_disabled` …) — failed turns only. */
  errorCode?: string;
  /** Why the turn failed — failed turns only. */
  errorMessage?: string;
  /** When the turn started, when the schema carried one. */
  startedAt?: string;
  /** When the turn finished, when the schema carried one. */
  finishedAt?: string;
  /** The assistant row a completed turn landed in. */
  resultMessageId?: string;
  /** Pre-formatted detail line (empty when no per-state fields were sent). */
  details: string;
}

/** One canonical queue turn — the union the route sends, one shape per status. */
export type QueuedTurn = Static<typeof HarnessQueuedTurnSchema>;

/**
 * Flatten a canonical queue turn into the panel's row shape.
 *
 * The wire shape is a union with one member per status, so per-state fields
 * only exist on the states that sent them — the row carries them there and
 * nowhere else, and pre-formats the compact detail line.
 * @param item - the decoded turn
 * @returns the row the table renders
 */
export function toHarnessQueueRow(item: QueuedTurn,): HarnessQueueTurn {
  const row: HarnessQueueTurn = {
    id: item.id,
    batchId: item.batchId,
    profile: item.profile,
    prompt: item.prompt,
    chatId: item.chatId,
    actorId: item.actorId,
    createdAt: item.createdAt,
    priority: item.priority,
    status: item.status,
    details: "",
  };

  if (item.status === "failed") {
    row.errorCode = item.errorCode;
    row.errorMessage = item.errorMessage;
  }

  if ("startedAt" in item && item.startedAt) { row.startedAt = item.startedAt; }
  if ("finishedAt" in item && item.finishedAt) { row.finishedAt = item.finishedAt; }
  if (item.status === "completed") { row.resultMessageId = item.resultMessageId; }
  row.details = formatHarnessQueueDetails(row,);

  return row;
}

/**
 * Format the shared admission budget occupancy for the panel.
 *
 * The budget is process-wide: harness turns, agent worktree slots and local
 * model backends all draw from it, so the queue panel shows the shared
 * in-use count against the operator's ceiling.
 * @param occupancy - the occupancy signal, when the route sent one
 * @returns the pre-formatted line, or "" when the route sent none
 */
export function formatSharedAdmission(occupancy: HarnessQueueOccupancy | undefined,): string {
  if (!occupancy) { return ""; }
  const { inUse, ceiling, } = occupancy.shared;
  if (ceiling === null) { return t("harnessQueue.sharedAdmissionDisabled",); }
  return t("harnessQueue.sharedAdmission", { used: inUse, ceiling, },);
}

/**
 * Format the per-profile occupancy strip shown beside the shared budget.
 * @param occupancy - the occupancy signal, when the route sent one
 * @returns one localized segment per profile, or "" when none are occupied
 */
export function formatProfileOccupancy(occupancy: HarnessQueueOccupancy | undefined,): string {
  if (!occupancy) { return ""; }
  return occupancy.byProfile.map((entry,) =>
    t("harnessQueue.profileAdmission", {
      profile: entry.profile,
      queued: entry.queued,
      running: entry.running,
    },)
  ).join(" · ",);
}

/**
 * Format the compact detail line for a turn's per-state fields.
 * @param row - the flattened turn
 * @returns localized started/finished/result segments, or "" when none were sent
 */
export function formatHarnessQueueDetails(row: HarnessQueueTurn,): string {
  const parts: string[] = [];
  if (row.startedAt) { parts.push(t("harnessQueue.startedAt", { at: row.startedAt, },),); }
  if (row.finishedAt) { parts.push(t("harnessQueue.finishedAt", { at: row.finishedAt, },),); }
  if (row.resultMessageId) { parts.push(t("harnessQueue.resultMessageId", { id: row.resultMessageId, },),); }
  return parts.join(" · ",);
}

/**
 * Format the queue status-line counts (present statuses only, fixed order).
 * @param rows - the loaded turns
 * @returns e.g. "queued 2 · running 1 · failed 1", or "" when none
 */
export function formatHarnessQueueStatusLine(rows: readonly HarnessQueueTurn[],): string {
  const counts = new Map<string, number>();
  for (const row of rows) { counts.set(row.status, (counts.get(row.status,) ?? 0) + 1,); }
  return HARNESS_QUEUE_STATUSES.filter((status,) => counts.has(status,))
    .map((status,) => `${status} ${counts.get(status,)}`)
    .join(" · ",);
}

/** Turns sharing one chat, in first-appearance order (queue tree level). */
export interface HarnessQueueGroup {
  chatId: string;
  turns: HarnessQueueTurn[];
}

/**
 * Group loaded turns by chat for the tree-grouped queue list. Group order
 * is first appearance; turns keep their loaded order inside the group.
 * @param rows - the loaded turns
 * @returns one group per chatId, in order
 */
export function groupHarnessQueueRowsByChat(rows: readonly HarnessQueueTurn[],): HarnessQueueGroup[] {
  const groups: HarnessQueueGroup[] = [];
  const byChat = new Map<string, HarnessQueueGroup>();
  for (const row of rows) {
    let group = byChat.get(row.chatId,);
    if (!group) {
      group = { chatId: row.chatId, turns: [], };
      byChat.set(row.chatId, group,);
      groups.push(group,);
    }

    group.turns.push(row,);
  }

  return groups;
}

/** One enqueue-form profile suggestion (name offered, flavor as label). */
export interface HarnessProfileOption {
  name: string;
  flavor: string;
}

/**
 * Shape settings profiles into enqueue-form suggestions, grouped by flavor
 * then name so the picker reads provider-first (omp model-browser pattern).
 * @param profiles - profiles from the settings response
 * @returns sorted suggestions; the form input stays free-text regardless
 */
export function toHarnessProfileOptions(profiles: HarnessSettingsView["profiles"],): HarnessProfileOption[] {
  return profiles
    .map((p,) => ({ name: p.name, flavor: p.flavor, }))
    .sort((a, b,) => a.flavor.localeCompare(b.flavor,) || a.name.localeCompare(b.name,));
}

/**
 * Whether the panel may offer cancel for a row.
 *
 * The guard mirrors the backend's queued-only rule; the route remains the
 * authority (a turn that started between load and click still answers 409).
 * @param row - the listed turn
 * @returns true only for a queued turn
 */
export function canCancelHarnessQueueTurn(row: HarnessQueueTurn,): boolean {
  return row.status === "queued";
}

/**
 * Whether the panel may offer priority edit for a row (queued only; the
 * route refuses other states with 409).
 * @param row - the listed turn
 * @returns true only for a queued turn
 */
export function canPrioritiseHarnessQueueTurn(row: HarnessQueueTurn,): boolean {
  return row.status === "queued";
}

/**
 * Whether the panel may offer interrupt for a row (running only; the route
 * refuses other states with 409).
 * @param row - the listed turn
 * @returns true only for a running turn
 */
export function canInterruptHarnessQueueTurn(row: HarnessQueueTurn,): boolean {
  return row.status === "running";
}

/**
 * Parse a priority edit input (the route body is an integer).
 * @param raw - the input's raw text
 * @returns the integer, or null when blank/non-integer
 */
export function parseHarnessQueuePriority(raw: string,): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") { return null; }
  const value = Number(trimmed,);
  return Number.isInteger(value,) ? value : null;
}

/** Queue statuses the status filter may send ("" = no filter). */
export const HARNESS_QUEUE_STATUSES = ["queued", "running", "completed", "failed", "cancelled",] as const;

/** Alpine component state for the harness queue panel. */
export interface AdminHarnessQueueState {
  rows: HarnessQueueTurn[];
  /** Pre-formatted shared admission budget line (empty when the route sent none). */
  sharedAdmission: string;
  /** Pre-formatted per-profile occupancy strip (empty when no profile is occupied). */
  profileAdmission: string;
  /** Latest compact line from the read-only harness SSE tail. */
  liveFrame: string;
  /** Per-status counts line for the loaded rows ("" when none loaded). */
  statusLine: string;
  /** Enqueue-form profile suggestions from the settings view (flavor-grouped). */
  profileOptions: HarnessProfileOption[];
  /** True once the lazy profile-suggestion fetch has run (focus-triggered). */
  profileOptionsLoaded: boolean;
  /** Loaded turns grouped by chat for the tree-grouped list. */
  groupedRows: HarnessQueueGroup[];
  /** Internal: the one open EventSource (null when the panel is hidden). */
  _harnessStream: EventSource | null;
  loading: boolean;
  /** True when the global generation pause is on: enqueue is blocked, controls stay live. */
  generationPaused: boolean;
  submitting: boolean;
  cancellingId: string | null;
  /** Turn id with a priority/interrupt request in flight (null when idle). */
  actingId: string | null;
  /** Status filter for the list load ("" = all statuses). */
  statusFilter: string;
  /** Free-text filter over the loaded rows ("" = show all loaded rows). */
  filterText: string;
  error: string;
  message: string;
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  turnKey: string;
  model: string;
  priority: string;
  deadline: string;
  worktreeRef: string;
  batchId: string;
  /** Load the queue (the panel's x-init calls this). */
  init(): Promise<void>;
  /** Reload the queue. */
  load(): Promise<void>;
  /** Refresh the global generation pause banner state (advisory; failures keep the last state). */
  loadPauseState(): Promise<void>;
  /** Load enqueue-form profile suggestions on first focus (best-effort; failure leaves free text). */
  loadProfileOptions(): Promise<void>;
  /** Enqueue the form's single turn. */
  enqueue(): Promise<void>;
  /** Cancel one queued turn. */
  cancel(id: string,): Promise<void>;
  /** Set one queued turn's priority from its edit input text. */
  setPriority(id: string, raw: string,): Promise<void>;
  /** Interrupt one running turn. */
  interrupt(id: string,): Promise<void>;
  /** Whether the cancel control is offered for a row. */
  canCancel(row: HarnessQueueTurn,): boolean;
  /** Whether the priority edit is offered for a row. */
  canPrioritise(row: HarnessQueueTurn,): boolean;
  /** Whether the interrupt control is offered for a row. */
  canInterrupt(row: HarnessQueueTurn,): boolean;
  /** Loaded rows narrowed by the free-text filter, grouped by chat. */
  filteredGroups(): HarnessQueueGroup[];
  /** Alpine teardown hook — closes the SSE tail when the tab hides the panel. */
  destroy(): void;
}
