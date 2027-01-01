// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Worlds page: search, create ──────────────────────────────
import { safeResponseJson, } from "../../utils";
import { t, } from "../alpine/i18n";
import { jsonBody, } from "../alpine/json";
import { locationEditActions, } from "../alpine/location-edit-actions";
import { log as rootLog, } from "../alpine/logger";
import { eventTarget, } from "../dom";
import { feFetch, } from "../fe-fetch";
import { showToast, } from "../ui";
import type { ChatTemplateMeta, } from "./new-chat/state";

const pageLog = rootLog.child({ module: "worlds", },);

interface LocationData {
  id: string;
  name: string;
  description: string | null;
  world_id: string;
}

globalThis.createWorld = async function(event: Event,) {
  event.preventDefault();
  const form = eventTarget<HTMLFormElement>(event,);
  if (!form) { return; }
  const formData = new FormData(form,);
  const data: Record<string, unknown> = {};
  formData.forEach((value, key,) => {
    data[key] = value;
  },);

  pageLog.debug("createWorld", { data, },);
  try {
    const res = await feFetch("/api/v1/worlds", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody(data,),
    },);

    pageLog.debug("createWorld response", { status: res.status, },);
    if (res.ok) {
      const responseData = await safeResponseJson(res,) as Record<string, any>;
      if (responseData === null) {
        throw new Error("Malformed JSON response",);
      }

      document.querySelector("#create-world-modal",)?.classList.remove("open",);
      showToast("success", t("toasts.worldCreated",),);
      location.assign(`/worlds/${encodeURIComponent(responseData.id,)}/edit`,);
    } else {
      const err = await safeResponseJson(res,) as Record<string, any>;
      if (err === null) {
        throw new Error("Malformed JSON response",);
      }

      showToast("error", err.error || t("worlds.wizardFailed",),);
    }
  } catch {
    showToast("error", t("toasts.networkError",),);
  }
};

// ── World detail: location CRUD ─────────────────────────────

globalThis.worldDetail = function(initial: {
  worldId: string;
  locations: LocationData[];
  templates?: ChatTemplateMeta[];
},) {
  return {
    worldId: initial.worldId,
    locations: initial.locations || [],
    templates: initial.templates || [],
    newLocationTemplateId: "template-world",
    newLocationTemplateFeatures: [] as string[],
    showCreateLocation: false,
    newLocationName: "",
    newLocationDesc: "",
    expandedLoc: "",
    editLocName: "",
    editLocDesc: "",

    /**
     * @returns {Promise<void>}
     */
    async init() {
      // Load chat setup templates (falls back to the seeded `world` default).
      if (this.templates.length === 0) {
        try {
          const res = await feFetch("/api/v1/chat-setup-templates",);
          if (res.ok) {
            const list = (await safeResponseJson(res,)) as ChatTemplateMeta[];
            if (list === null) {
              throw new Error("Malformed JSON response",);
            }

            if (Array.isArray(list,)) { this.templates = list; }
          }
        } catch {
          /* ignore — default template still works server-side */
        }
      }

      this.newLocationTemplateId = this.templates.some((t,) => t.id === "template-world")
        ? "template-world"
        : (this.templates[0]?.id ?? "template-world");

      this.onTemplateChange();
    },

    /**
     * @returns {void}
     */
    onTemplateChange() {
      const t = this.templates.find((x,) => x.id === this.newLocationTemplateId);
      this.newLocationTemplateFeatures = t?.features ?? [];
    },

    get locationCount(): number {
      return this.locations.length;
    },

    ...locationEditActions,

    /**
     * @returns {Promise<void>}
     */
    async createLocation() {
      if (!this.newLocationName.trim()) { return; }
      try {
        const res = await feFetch(`/api/v1/worlds/${this.worldId}/locations`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.newLocationName.trim(),
            description: this.newLocationDesc.trim() || null,
            templateId: this.newLocationTemplateId,
          },),
        },);

        if (res.ok) {
          const data = await safeResponseJson(res,) as Record<string, any>;
          if (data === null) {
            throw new Error("Malformed JSON response",);
          }

          this.locations.push({
            id: data.id,
            name: this.newLocationName.trim(),
            description: this.newLocationDesc.trim() || null,
            world_id: this.worldId,
          },);

          this.showCreateLocation = false;
          this.newLocationName = "";
          this.newLocationDesc = "";
          showToast("success", t("toasts.locationCreated",),);
        } else {
          const err = await safeResponseJson(res,) as Record<string, any>;
          if (err === null) {
            throw new Error("Malformed JSON response",);
          }

          showToast("error", err.message || t("toasts.failedAddLocation",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    /**
     * @param {string} locId
     * @returns {Promise<void>}
     */
    async deleteLocation(locId: string,) {
      try {
        const res = await feFetch(`/api/v1/worlds/${this.worldId}/locations/${locId}`, { method: "DELETE", },);
        if (res.ok) {
          const remaining: LocationData[] = [];
          for (const l of this.locations) {
            if (l.id !== locId) { remaining.push(l,); }
          }

          this.locations = remaining;
          showToast("success", t("toasts.locationDeleted",),);
        } else {
          const err = await safeResponseJson(res,) as Record<string, any>;
          if (err === null) {
            throw new Error("Malformed JSON response",);
          }

          showToast("error", err.message || t("toasts.failed",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async initializeStates() {
      try {
        const res = await feFetch(`/api/v1/worlds/${this.worldId}/initialize-states`, { method: "POST", },);
        if (res.ok) {
          const data = await safeResponseJson(res,) as Record<string, any>;
          if (data === null) {
            throw new Error("Malformed JSON response",);
          }

          showToast(
            "success",
            t("toasts.statesInitialized", {
              locations: data.locations_initialized,
              npcs: data.npcs_initialized,
            },),
          );
        } else {
          showToast("error", t("toasts.failedInitializeStates",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },
  };
};
