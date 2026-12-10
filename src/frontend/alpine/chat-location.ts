// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat location panel: change/transfer location, join chats at a location.
// Drives existing endpoints only; no access-check logic modified.
import { safeResponseJson, } from "../../utils";
import { deriveLocationAmbience, NEUTRAL_AMBIENCE, } from "./chat/location-ambience";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat-location", },);

/** A location row returned by the location explorer endpoint. */
export interface ChatLocationRow {
  id: string;
  name: string;
  description: string | null;
  kind?: string | null;
}

/** A location-state row returned by the location explorer endpoint. */
export interface ChatLocationStateRow {
  location_id: string;
  atmosphere: string | null;
  weather: string | null;
  time_of_day: string | null;
  description_override: string | null;
}

const LOCATION_CHANGED_EVENT = "chat:location-changed";

export const chatLocation: Partial<ChatState> & ThisType<ChatState> = {
  _locations: [] as ChatLocationRow[],
  _locationStates: [] as ChatLocationStateRow[],
  _locationsLoading: false,
  _locationOpen: false,
  _selectedLocationId: "" as string,
  _chatWorldId: null as string | null,
  _chatCurrentLocationId: null as string | null,
  _chatRecentLocationChanged: false,
  _locationBusy: false,
  _locationFlagTimer: null as ReturnType<typeof setTimeout> | null,
  _locationJoinableChats: [] as {
    chatId: string;
    chatName: string;
    participantCount: number;
    lastActiveAt: string | null;
  }[],

  toggleLocationPanel() {
    this._locationOpen = !this._locationOpen;
    if (this._locationOpen && this.activeChat) {
      this.loadLocations();
    }
  },

  /** Mark recently-changed flag; cancel any pending reset timer first (rapid changes). */
  _scheduleRecentLocationFlagReset() {
    if (this._locationFlagTimer) {
      globalThis.clearTimeout(this._locationFlagTimer,);
    }

    this._locationFlagTimer = globalThis.setTimeout(() => {
      this._chatRecentLocationChanged = false;
      this._locationFlagTimer = null;
    }, 2500,);
  },

  /** Load the world's locations and chat metadata for the active chat. */
  async loadLocations() {
    if (!this.activeChat) { return; }
    this._locationsLoading = true;
    try {
      const worldId = await this._locationWorldId();
      if (!worldId) {
        this._locations = [];
        this._locationStates = [];
        return;
      }

      const res = await apiFetch(`/api/v1/worlds/${worldId}/location-explorer`,);
      if (res.ok) {
        const body = await safeResponseJson(res,) as any;
        if (body === null) { throw new Error("Malformed JSON response",); }
        const data = (body?.data ?? {}) as { locations?: ChatLocationRow[]; states?: ChatLocationStateRow[] };
        this._locations = data.locations ?? [];
        this._locationStates = data.states ?? [];
        if (!this._selectedLocationId && this._locations.length > 0) {
          this._selectedLocationId = this._chatCurrentLocationId ?? (this._locations[0]?.id ?? "");
        }
      } else {
        this._locations = [];
        this._locationStates = [];
      }

      await this.loadLocationJoinable();
    } catch (error) {
      log.warn("loadLocations failed", { error: String(error,), },);
      this._locations = [];
      this._locationStates = [];
    } finally {
      this._locationsLoading = false;
    }
  },

  /** Resolve the chat's world id, preferring the loaded row over the detail endpoint. */
  async _locationWorldId(): Promise<string | null> {
    if (this._chatWorldId) { return this._chatWorldId; }
    const current = this.currentChat as {
      world_id?: string | null;
      current_location_id?: string | null;
    } | null;

    if (current?.world_id) {
      this._chatWorldId = current.world_id;
      this._chatCurrentLocationId = current.current_location_id ?? null;
      return current.world_id;
    }

    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}`,);
      if (!res.ok) { return null; }
      const chat = await safeResponseJson(res,) as any;
      if (chat === null) { throw new Error("Malformed JSON response",); }
      this._chatWorldId = (chat?.world_id as string | null) ?? null;
      this._chatCurrentLocationId = (chat?.current_location_id as string | null) ?? null;
      return this._chatWorldId;
    } catch (error) {
      log.warn("resolve chat world_id failed", { error: String(error,), },);
      return null;
    }
  },

  get selectedLocationName() {
    return this._locations.find((l,) => l.id === this._selectedLocationId)?.name ?? null;
  },

  get currentLocationName() {
    return this._locations.find((l,) => l.id === this._chatCurrentLocationId)?.name ?? null;
  },

  /** Shared <option> view-model for the location-options.html partial. */
  get optionItems() {
    return this._locations;
  },

  /** Derived ambience for the active chat location (neutral when unknown). */
  get locationAmbience() {
    const loc = this._locations.find((l,) => l.id === this._chatCurrentLocationId);
    if (!loc) { return NEUTRAL_AMBIENCE; }
    const state = this._locationStates.find((s,) => s.location_id === loc.id);
    return deriveLocationAmbience({
      name: loc.name,
      kind: loc.kind ?? null,
      atmosphere: state?.atmosphere ?? null,
      weather: state?.weather ?? null,
      timeOfDay: state?.time_of_day ?? null,
      description: state?.description_override ?? loc.description ?? null,
    },);
  },

  /** Change the chat's location in place (PUT). Ownership-gated server-side. */
  async changeChatLocation() {
    if (!this.activeChat || !this._selectedLocationId || this._locationBusy) { return; }
    if (this._selectedLocationId === this._chatCurrentLocationId) {
      this.$dispatch?.("show-toast", { type: "info", message: t("toasts.chatAlreadyInLocation",), },);
      return;
    }

    this._locationBusy = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/location`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ locationId: this._selectedLocationId, },),
      },);

      if (res.ok) {
        this._chatCurrentLocationId = this._selectedLocationId;
        this._chatRecentLocationChanged = true;
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.locationUpdated",), },);
        this._emitLocationChanged();
        // Reflect the new location in the chat list, background auto-sync, and joinable list.
        const reload = await Promise.allSettled([this.loadChats?.(), this.loadBackground?.(),],);
        if (reload.some((r,) => r.status === "rejected")) { throw new Error("chat reload failed",); }
        await this.loadLocationJoinable();
        this._scheduleRecentLocationFlagReset();
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedChangeLocation",), },);
      }
    } catch (error) {
      log.warn("changeChatLocation failed", { error: String(error,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedChangeLocation",), },);
    } finally {
      this._locationBusy = false;
    }
  },

  /** Transfer the chat to a location (POST). Participant-gated server-side. */
  async transferChatLocation() {
    if (!this.activeChat || !this._selectedLocationId || this._locationBusy) { return; }
    this._locationBusy = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ locationId: this._selectedLocationId, },),
      },);

      if (res.ok) {
        this._chatCurrentLocationId = this._selectedLocationId;
        this._chatRecentLocationChanged = true;
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.chatTransferred",), },);
        this._emitLocationChanged();
        const reload = await Promise.allSettled([this.loadChats?.(), this.loadBackground?.(),],);
        if (reload.some((r,) => r.status === "rejected")) { throw new Error("chat reload failed",); }
        await this.loadLocationJoinable();
        this._scheduleRecentLocationFlagReset();
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedTransferChat",), },);
      }
    } catch (error) {
      log.warn("transferChatLocation failed", { error: String(error,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedTransferChat",), },);
    } finally {
      this._locationBusy = false;
    }
  },

  /** Load discoverable chats already at the selected location. */
  async loadLocationJoinable() {
    if (!this._selectedLocationId) {
      this._locationJoinableChats = [];
      return;
    }

    try {
      const res = await apiFetch(
        `/api/v1/chats/joinable?location=${encodeURIComponent(this._selectedLocationId,)}`,
      );

      if (!res.ok) {
        this._locationJoinableChats = [];
        return;
      }

      const body = await safeResponseJson(res,) as any;
      if (body === null) { throw new Error("Malformed JSON response",); }
      const data = Array.isArray(body,)
        ? body
        : (body as {
          data?: { chatId: string; chatName: string; participantCount: number; lastActiveAt: string | null }[];
        }).data ?? [];

      this._locationJoinableChats = Array.from(data, (r,) => ({
        chatId: r.chatId as string,
        chatName: r.chatName as string,
        participantCount: (r.participantCount as number) ?? 0,
        lastActiveAt: (r.lastActiveAt as string | null) ?? null,
      }),);
    } catch (error) {
      log.warn("loadLocationJoinable failed", { error: String(error,), },);
      this._locationJoinableChats = [];
    }
  },

  /**
   * Join a discovered chat, then refresh the location-scoped list.
   * @param chatId
   */
  async joinLocationChat(chatId: string,) {
    await this.joinChat(chatId,);
    await this.loadLocationJoinable();
  },

  /** Broadcast a location change so the VN renderer can trigger a transition. */
  _emitLocationChanged() {
    globalThis.dispatchEvent(
      new CustomEvent(LOCATION_CHANGED_EVENT, {
        detail: {
          chatId: this.activeChat,
          locationId: this._selectedLocationId,
          locationName: this.selectedLocationName,
        },
      },),
    );
  },
};
