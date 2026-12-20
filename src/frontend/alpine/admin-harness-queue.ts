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
import { safeResponseJson, } from "../../utils";
import { readGenerationPause, } from "./admin-generation-pause";
import { JSON_HEADERS, SETTINGS_URL, } from "./admin-harness-detail";
import {
  buildHarnessQueueEnqueuePayload,
  harnessQueueErrorMessage,
} from "./admin-harness-queue-form";
import {
  type AdminHarnessQueueState,
  canCancelHarnessQueueTurn,
  canInterruptHarnessQueueTurn,
  canPrioritiseHarnessQueueTurn,
  formatHarnessQueueStatusLine,
  formatProfileOccupancy,
  formatSharedAdmission,
  groupHarnessQueueRowsByChat,
  HARNESS_QUEUE_STATUSES,
  type HarnessQueueTurn,
  parseHarnessQueuePriority,
  type QueuedTurn,
  toHarnessProfileOptions,
  toHarnessQueueRow,
} from "./admin-harness-queue-model";
import { HarnessQueueResponse, HarnessSettingsNullable, } from "./admin-harness-schema";
import { connectHarnessStream, disconnectHarnessStream, } from "./admin-harness-stream";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { parseOr, } from "./validation";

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
    statusLine: "",
    profileOptions: [],
    profileOptionsLoaded: false,
    groupedRows: [],
    _harnessStream: null,
    generationPaused: false,
    loading: false,
    submitting: false,
    cancellingId: null,
    actingId: null,
    statusFilter: "",
    filterText: "",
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
      await this.loadPauseState();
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
        this.statusLine = formatHarnessQueueStatusLine(this.rows,);
        this.groupedRows = groupHarnessQueueRowsByChat(this.rows,);
        this.sharedAdmission = formatSharedAdmission(data.occupancy,);
        this.profileAdmission = formatProfileOccupancy(data.occupancy,);
      } catch (error) {
        this.error = harnessQueueErrorMessage(error, "harnessQueue.loadFailed",);
        // Keep the last good frame: a failed manual refresh must not blank the panel.
      } finally {
        this.loading = false;
      }
    },

    async loadPauseState() {
      try {
        this.generationPaused = (await readGenerationPause()).paused;
      } catch {
        // Pause state is advisory here; the enqueue route remains the authority.
      }
    },

    async loadProfileOptions() {
      if (this.profileOptionsLoaded) { return; }
      this.profileOptionsLoaded = true;
      try {
        const res = await apiFetch(SETTINGS_URL, JSON_HEADERS,);
        const data = parseOr(HarnessSettingsNullable, await safeResponseJson(res,), null, () => undefined,);
        this.profileOptions = data === null ? [] : toHarnessProfileOptions(data.profiles,);
      } catch {
        this.profileOptions = [];
      }
    },

    async enqueue() {
      if (this.submitting) { return; }
      if (this.generationPaused) {
        this.error = t("harnessQueue.paused",);
        return;
      }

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
        if ((error as { status?: number } | null)?.status === 409) { this.generationPaused = true; }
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

    filteredGroups() {
      const text = this.filterText.trim().toLowerCase();
      if (text === "") { return this.groupedRows; }
      return groupHarnessQueueRowsByChat(
        this.rows.filter((row,) =>
          [row.status, row.profile, row.prompt, row.chatId, row.actorId, row.errorMessage ?? "",]
            .some((field,) => field.toLowerCase().includes(text,))
        ),
      );
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminHarnessQueue = createAdminHarnessQueue;

export {
  type AdminHarnessQueueState,
  canCancelHarnessQueueTurn,
  canInterruptHarnessQueueTurn,
  canPrioritiseHarnessQueueTurn,
  formatHarnessQueueDetails,
  formatHarnessQueueStatusLine,
  formatProfileOccupancy,
  formatSharedAdmission,
  groupHarnessQueueRowsByChat,
  HARNESS_QUEUE_STATUSES,
  type HarnessProfileOption,
  type HarnessQueueGroup,
  type HarnessQueueTurn,
  parseHarnessQueuePriority,
  toHarnessProfileOptions,
  toHarnessQueueRow,
} from "./admin-harness-queue-model";

export {
  buildHarnessQueueEnqueuePayload,
  type HarnessQueueEnqueueForm,
  type HarnessQueueEnqueuePayload,
  harnessQueueErrorMessage,
  type HarnessQueuePayloadResult,
} from "./admin-harness-queue-form";
