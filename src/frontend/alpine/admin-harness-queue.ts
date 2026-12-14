// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 290

/**
 * Admin harness turn-queue panel state.
 *
 * Talks to the shipped admin-gated routes in src/routes/harness/queue.ts:
 *   GET  /api/v1/harness/queue — list turns
 *   POST /api/v1/harness/queue — enqueue one turn
 *   POST /api/v1/harness/queue/turns/:id/cancel — cancel a QUEUED turn
 *   POST /api/v1/harness/queue/turns/:id/priority — set a QUEUED turn's priority
 *   POST /api/v1/harness/queue/turns/:id/interrupt — interrupt a RUNNING turn
 *
 * Only `queued` turns may be cancelled/reprioritised and only `running`
 * turns may be interrupted; the route remains the authority (a turn that
 * changed state since load answers 409, surfaced as the error message).
 * 401/403 are ordinary states on this admin page and render as messages
 * rather than crashing the panel.
 */
import { type Static, } from "@sinclair/typebox";
import { safeResponseJson, } from "../../utils";
import { toDate, } from "../../utils/date";
import { getThrownErrorMessage, } from "../fe-fetch";
import {
  HarnessQueuedTurnSchema,
  type HarnessQueueOccupancy,
  HarnessQueueResponse,
} from "./admin-harness-schema";
import { connectHarnessStream, disconnectHarnessStream, } from "./admin-harness-stream";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { parseOr, } from "./validation";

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
type QueuedTurn = Static<typeof HarnessQueuedTurnSchema>;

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

/** The enqueue form, bound field-for-field by the panel partial. */
export interface HarnessQueueEnqueueForm {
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
}

/** POST body for /harness/queue; blank optionals are absent, not empty. */
export interface HarnessQueueEnqueuePayload {
  turns: {
    profile: string;
    prompt: string;
    chatId: string;
    actorId: string;
    turnKey?: string;
    model?: string;
    priority?: number;
    deadline?: string;
    worktreeRef?: string;
  }[];
  batchId?: string;
}

/** `optional` marks a non-finite priority or a non-date-time deadline. */
export type HarnessQueuePayloadResult =
  | { ok: true; payload: HarnessQueueEnqueuePayload }
  | { ok: false; reason: "required" | "optional" };

/** The route date-time format needs a time component, not a bare date. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Build the enqueue body from the form, mirroring the route contract:
 * non-empty strings, finite priority, ISO date-time; blank optionals omitted.
 * `worktreeRef` passes through untouched — the route resolves it against the
 * request principal and the server cwd, so the client cannot preempt it.
 * @param form - the panel form state
 * @returns the payload or the first validation failure
 */
export function buildHarnessQueueEnqueuePayload(form: HarnessQueueEnqueueForm,): HarnessQueuePayloadResult {
  const profile = form.profile.trim();
  const prompt = form.prompt.trim();
  const chatId = form.chatId.trim();
  const actorId = form.actorId.trim();
  if (!profile || !prompt || !chatId || !actorId) { return { ok: false, reason: "required", }; }

  const turn: HarnessQueueEnqueuePayload["turns"][number] = { profile, prompt, chatId, actorId, };
  const turnKey = form.turnKey.trim();
  if (turnKey) { turn.turnKey = turnKey; }
  const model = form.model.trim();
  if (model) { turn.model = model; }
  const worktreeRef = form.worktreeRef.trim();
  if (worktreeRef) { turn.worktreeRef = worktreeRef; }

  const priorityRaw = form.priority.trim();
  if (priorityRaw) {
    const priority = Number(priorityRaw,);
    if (!Number.isFinite(priority,)) { return { ok: false, reason: "optional", }; }
    turn.priority = priority;
  }

  const deadlineRaw = form.deadline.trim();
  if (deadlineRaw) {
    const parsed = toDate(deadlineRaw,);
    if (!DATE_TIME.test(deadlineRaw,) || Number.isNaN(parsed.getTime(),)) {
      return { ok: false, reason: "optional", };
    }

    turn.deadline = parsed.toISOString();
  }

  const payload: HarnessQueueEnqueuePayload = { turns: [turn,], };
  const batchId = form.batchId.trim();
  if (batchId) { payload.batchId = batchId; }
  return { ok: true, payload, };
}

/**
 * The message shown for a failed queue request.
 *
 * `apiFetch` throws on every non-2xx; a 403 (no admin grant) and a 401 (no
 * session) are expected states here. `feFetch` throws a bare
 * `Error("Unauthorized")` on a 401, so the message is the only signal there.
 * @param error - the error the request threw
 * @param fallbackKey - i18n key used when the failure carried no reason
 * @returns the message to show
 */
export function harnessQueueErrorMessage(error: unknown, fallbackKey: string,): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 403) { return t("harnessQueue.forbidden",); }
  if (status === 401 || (error instanceof Error && error.message === "Unauthorized")) {
    return t("harnessQueue.unauthorized",);
  }

  return getThrownErrorMessage(error, t(fallbackKey,),);
}

/** Alpine component state for the harness queue panel. */
export interface AdminHarnessQueueState {
  rows: HarnessQueueTurn[];
  /** Pre-formatted shared admission budget line (empty when the route sent none). */
  sharedAdmission: string;
  /** Pre-formatted per-profile occupancy strip (empty when no profile is occupied). */
  profileAdmission: string;
  /** Latest compact line from the read-only harness SSE tail. */
  liveFrame: string;
  /** Internal: the one open EventSource (null when the panel is hidden). */
  _harnessStream: EventSource | null;
  loading: boolean;
  submitting: boolean;
  cancellingId: string | null;
  /** Turn id with a priority/interrupt request in flight (null when idle). */
  actingId: string | null;
  /** Status filter for the list load ("" = all statuses). */
  statusFilter: string;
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
  /** Alpine teardown hook — closes the SSE tail when the tab hides the panel. */
  destroy(): void;
}

/**
 * Build a fresh queue panel state. Registered globally so the panel partial
 * can use `x-data="adminHarnessQueue()"`, the same pattern as adminDbBackup().
 * @returns the panel state
 */
export function createAdminHarnessQueue(): AdminHarnessQueueState {
  return {
    rows: [],
    sharedAdmission: "",
    profileAdmission: "",
    liveFrame: "",
    _harnessStream: null,
    loading: false,
    submitting: false,
    cancellingId: null,
    actingId: null,
    statusFilter: "",
    error: "",
    message: "",
    profile: "",
    prompt: "",
    chatId: "",
    actorId: "",
    turnKey: "",
    model: "",
    priority: "",
    deadline: "",
    worktreeRef: "",
    batchId: "",

    async init() {
      connectHarnessStream(this,);
      await this.load();
    },

    async load() {
      if (this.loading) { return; }
      this.loading = true;
      this.error = "";
      try {
        const statusQuery = (HARNESS_QUEUE_STATUSES as readonly string[]).includes(this.statusFilter,)
          ? `&status=${this.statusFilter}`
          : "";

        const res = await apiFetch(`/api/v1/harness/queue?limit=200${statusQuery}`, {
          headers: { Accept: "application/json", },
        },);

        const body = await safeResponseJson(res,);
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        const data = parseOr(HarnessQueueResponse, body, { items: [] as QueuedTurn[], }, () => {
          this.error = t("harness.errorShape",);
        },);

        this.rows = data.items.map(toHarnessQueueRow,);
        this.sharedAdmission = formatSharedAdmission(data.occupancy,);
        this.profileAdmission = formatProfileOccupancy(data.occupancy,);
      } catch (error) {
        this.error = harnessQueueErrorMessage(error, "harnessQueue.loadFailed",);
        // Keep the last good frame: a failed manual refresh must not blank the panel.
      } finally {
        this.loading = false;
      }
    },

    async enqueue() {
      if (this.submitting) { return; }
      const result = buildHarnessQueueEnqueuePayload(this,);
      if (!result.ok) {
        this.error = t(
          result.reason === "required"
            ? "harnessQueue.formRequired"
            : "harnessQueue.invalidOptional",
        );

        return;
      }

      this.submitting = true;
      this.error = "";
      this.message = "";
      try {
        await apiFetch("/api/v1/harness/queue", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody(result.payload,),
        },);

        this.message = t("harnessQueue.enqueued",);
        this.prompt = "";
        await this.load();
      } catch (error) {
        this.error = harnessQueueErrorMessage(error, "harnessQueue.enqueueFailed",);
      } finally {
        this.submitting = false;
      }
    },

    async cancel(id: string,) {
      const row = this.rows.find((candidate,) => candidate.id === id);
      if (!row || !canCancelHarnessQueueTurn(row,) || this.cancellingId !== null) { return; }

      this.cancellingId = id;
      this.error = "";
      this.message = "";
      try {
        await apiFetch(`/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/cancel`, {
          method: "POST",
          headers: { Accept: "application/json", },
        },);

        this.message = t("harnessQueue.cancelled",);
        await this.load();
      } catch (error) {
        this.error = harnessQueueErrorMessage(error, "harnessQueue.cancelFailed",);
      } finally {
        this.cancellingId = null;
      }
    },

    async setPriority(id: string, raw: string,) {
      const row = this.rows.find((candidate,) => candidate.id === id);
      if (!row || !canPrioritiseHarnessQueueTurn(row,) || this.actingId !== null) { return; }

      const priority = parseHarnessQueuePriority(raw,);
      if (priority === null) {
        this.error = t("harnessQueue.invalidPriority",);
        return;
      }

      this.actingId = id;
      this.error = "";
      this.message = "";
      try {
        await apiFetch(`/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/priority`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ priority, },),
        },);

        this.message = t("harnessQueue.priorityUpdated",);
        await this.load();
      } catch (error) {
        this.error = harnessQueueErrorMessage(error, "harnessQueue.priorityFailed",);
      } finally {
        this.actingId = null;
      }
    },

    async interrupt(id: string,) {
      const row = this.rows.find((candidate,) => candidate.id === id);
      if (!row || !canInterruptHarnessQueueTurn(row,) || this.actingId !== null) { return; }

      this.actingId = id;
      this.error = "";
      this.message = "";
      try {
        await apiFetch(`/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/interrupt`, {
          method: "POST",
          headers: { Accept: "application/json", },
        },);

        this.message = t("harnessQueue.interrupted",);
        await this.load();
      } catch (error) {
        this.error = harnessQueueErrorMessage(error, "harnessQueue.interruptFailed",);
      } finally {
        this.actingId = null;
      }
    },

    destroy() {
      disconnectHarnessStream(this,);
    },

    canCancel(row: HarnessQueueTurn,) {
      return canCancelHarnessQueueTurn(row,);
    },

    canPrioritise(row: HarnessQueueTurn,) {
      return canPrioritiseHarnessQueueTurn(row,);
    },

    canInterrupt(row: HarnessQueueTurn,) {
      return canInterruptHarnessQueueTurn(row,);
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminHarnessQueue = createAdminHarnessQueue;
