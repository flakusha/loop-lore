// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World Timeline Bar — Alpine component for world-detail timeline branch selector.
 */
import { safeResponseJson, } from "../../utils";
import { autoResize as autoResizeImpl, } from "../alpine/auto-resize";
import { jsonBody, } from "../alpine/json";
import { log as rootLog, } from "../alpine/logger";
import { feFetch, } from "../fe-fetch";
import { showToast, t, } from "../ui";

const log = rootLog.child({ module: "world-timeline", },);

interface WorldTimeline {
  id: string;
  world_id: string;
  name: string;
  description: string | null;
  is_prime: number;
  created_at: string;
  /** Events recorded on this branch (world_timeline_events count). */
  eventCount: number;
}

interface WorldTimelineBarState {
  worldId: string;
  timelines: WorldTimeline[];
  selectedTimeline: string;
  showCreate: boolean;
  newName: string;
  newDesc: string;
  /** Timeline id currently being renamed inline (empty = none). */
  editingId: string;
  /** Inline rename draft. */
  editingName: string;
  init(): Promise<void>;
  loadTimelines(): Promise<void>;
  /** Select a branch from the timeline list and re-scope the detail fragment. */
  selectTimeline(id: string,): void;
  switchTimeline(): Promise<void>;
  createTimeline(): Promise<void>;
  /** Start inline rename for a timeline. */
  startRename(tl: WorldTimeline,): void;
  /** Cancel inline rename. */
  cancelRename(): void;
  /** PUT {name} for the timeline being renamed. */
  renameTimeline(): Promise<void>;
  /** Delete a non-prime timeline (confirm + reselect prime). */
  deleteTimeline(tl: WorldTimeline,): Promise<void>;
  /** Persist the selection server-side; fire-and-forget, warn-only. */
  persistSelection(): void;
  /** Resize a textarea to fit its content. */
  autoResize(el: HTMLTextAreaElement,): void;
}

/**
 * @param worldId
 */
function worldTimelineBarImpl(
  this: WorldTimelineBarState,
  worldId: string,
): WorldTimelineBarState {
  return {
    worldId,
    timelines: [],
    selectedTimeline: "",
    showCreate: false,
    newName: "",
    newDesc: "",
    editingId: "",
    editingName: "",

    /**
     * @returns {Promise<void>}
     */
    async init() {
      await this.loadTimelines();
    },

    /**
     * @returns {Promise<void>}
     */
    async loadTimelines() {
      try {
        const res = await feFetch(`/api/v1/worlds/${this.worldId}/timelines`,);
        if (res.ok) {
          const data = (await safeResponseJson(res,)) as { data: WorldTimeline[] };
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.timelines = data.data ?? [];
          if (!this.selectedTimeline) {
            const prime = this.timelines.find((t,) => t.is_prime);
            this.selectedTimeline = prime?.id ?? this.timelines[0]?.id ?? "";
          }
        }
      } catch (error) {
        log.warn("loadTimelines failed", { error: String(error,), },);
      }
    },

    /** Select a branch and re-scope the detail fragment to it. */
    selectTimeline(id: string,) {
      if (id === this.selectedTimeline) { return; }
      this.selectedTimeline = id;
      void this.switchTimeline();
    },

    /**
     * @returns {Promise<void>}
     */
    async switchTimeline() {
      const hasBranch = this.timelines.some((t,) => t.id === this.selectedTimeline);
      if (!hasBranch || !document.querySelector("#world-detail",)) { return; }
      this.persistSelection();
      const url = `/dynamic/worlds/${this.worldId}/detail?timeline=` +
        `${encodeURIComponent(this.selectedTimeline,)}`;

      // Fragment swap only — no full page reload: htmx.ajax targets the
      // #world-detail container and swaps its innerHTML.
      htmx.ajax("GET", url, { target: "#world-detail", swap: "innerHTML", },);
    },

    /**
     * @returns {Promise<void>}
     */
    async createTimeline() {
      if (!this.newName.trim()) { return; }
      try {
        const res = await feFetch(`/api/v1/worlds/${this.worldId}/timelines`, {
          method: "POST",
          body: jsonBody({
            name: this.newName.trim(),
            description: this.newDesc.trim() || undefined,
          },),
        },);

        if (res.ok) {
          const data = (await safeResponseJson(res,)) as { data: WorldTimeline };
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.timelines.push(data.data,);
          this.selectedTimeline = data.data.id;
          this.showCreate = false;
          this.newName = "";
          this.newDesc = "";
          showToast("success", t("toasts.timelineCreated",),);
        } else {
          const err = (await safeResponseJson(res,)) as { message?: string };
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.message ?? t("toasts.failedCreateTimeline",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    /**
     * Fire-and-forget POST .../timelines/:id/select: record the caller's
     * selection server-side. Warn-only — a failed persist never blocks the
     * fragment swap in switchTimeline.
     */
    persistSelection() {
      const id = this.selectedTimeline;
      if (!id) { return; }
      void feFetch(
        `/api/v1/worlds/${this.worldId}/timelines/${encodeURIComponent(id,)}/select`,
        { method: "POST", },
      ).then((res,) => {
        if (!res.ok) { log.warn("timeline select persist failed", { status: res.status, },); }
      },).catch((error,) => {
        log.warn("timeline select persist failed", { error: String(error,), },);
      },);
    },

    startRename(tl: WorldTimeline,) {
      this.editingId = tl.id;
      this.editingName = tl.name;
    },

    cancelRename() {
      this.editingId = "";
      this.editingName = "";
    },

    /**
     * PUT {name} for the timeline being renamed; mirrors createTimeline's
     * error path (server message toast, network toast on throw).
     * @returns {Promise<void>}
     */
    async renameTimeline() {
      const id = this.editingId;
      const name = this.editingName.trim();
      if (!id || !name) { return; }
      try {
        const res = await feFetch(`/api/v1/worlds/${this.worldId}/timelines/${encodeURIComponent(id,)}`, {
          method: "PUT",
          body: jsonBody({ name, },),
        },);

        if (res.ok) {
          const data = (await safeResponseJson(res,)) as { data: WorldTimeline };
          const updated = data?.data;
          this.timelines = this.timelines.map((tl,) => tl.id === id ? { ...tl, name: updated?.name ?? name, } : tl);
          this.cancelRename();
          showToast("success", t("toasts.timelineUpdated",),);
        } else {
          const err = (await safeResponseJson(res,)) as { message?: string };
          showToast("error", err?.message ?? t("toasts.failedUpdateTimeline",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    /**
     * Delete a non-prime timeline after confirmation; the prime branch is
     * refused client-side. When the deleted branch was selected, the prime
     * branch is re-selected (and the fragment re-scoped to it).
     * @param tl - timeline to delete
     * @returns {Promise<void>}
     */
    async deleteTimeline(tl: WorldTimeline,) {
      if (tl.is_prime) { return; }
      if (!confirm(t("toasts.confirmDeleteTimeline",),)) { return; }
      try {
        const res = await feFetch(
          `/api/v1/worlds/${this.worldId}/timelines/${encodeURIComponent(tl.id,)}`,
          { method: "DELETE", },
        );

        if (!res.ok) {
          const err = (await safeResponseJson(res,)) as { message?: string };
          showToast("error", err?.message ?? t("toasts.failedDeleteTimeline",),);
          return;
        }

        const wasSelected = this.selectedTimeline === tl.id;
        this.timelines = this.timelines.filter((entry,) => entry.id !== tl.id);
        if (this.editingId === tl.id) { this.cancelRename(); }
        if (wasSelected) {
          const prime = this.timelines.find((entry,) => entry.is_prime);
          this.selectedTimeline = prime?.id ?? this.timelines[0]?.id ?? "";
          if (this.selectedTimeline) { await this.switchTimeline(); }
        }

        showToast("success", t("toasts.timelineDeleted",),);
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    autoResize(el: HTMLTextAreaElement,) {
      autoResizeImpl(el,);
    },
  };
}

(globalThis as unknown as Record<string, unknown>)["worldTimelineBar"] = worldTimelineBarImpl;

export type { WorldTimeline, WorldTimelineBarState, };
