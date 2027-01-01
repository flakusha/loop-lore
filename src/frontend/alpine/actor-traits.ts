// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 270

// ── Character permanent traits panel.
// Drives:
//   GET    /api/v1/actors/:actorId/traits
//   POST   /api/v1/actors/:actorId/traits
//   PUT    /api/v1/actors/:actorId/traits/:traitName
//   DELETE /api/v1/actors/:actorId/traits/:traitName
// Pairs with `src/components/character/traits-panel.html`.
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { TRAIT_CATEGORIES, } from "./actor-traits-types";
import type {
  ActorTraitsState,
  PermanentTrait,
  TraitDraft,
} from "./actor-traits-types";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";

export { TRAIT_CATEGORIES, } from "./actor-traits-types";
export type {
  ActorTraitsState,
  PermanentTrait,
  TraitDraft,
} from "./actor-traits-types";

const log = rootLog.child({ module: "actor-traits", },);

const emptyDraft = (): TraitDraft => ({
  category: "personality",
  name: "",
  value: "",
  editingName: null,
});

const CATEGORY_LABELS: Record<string, string> = {
  personality: "Personality",
  physical: "Physical",
  background: "Background",
  skill: "Skill",
  weakness: "Weakness",
  custom: "Custom",
};

export const actorTraits: ActorTraitsState = {
  _trActorId: null,
  traits: [],
  traitsLoading: false,
  traitsError: "",
  search: "",
  categoryFilter: "",
  draft: emptyDraft(),
  busy: false,
  message: "",
  error: "",

  setActorId(actorId: string,) {
    if (this._trActorId === actorId) { return; }
    this._trActorId = actorId;
    this.traits = [];
    this.traitsError = "";
    this.search = "";
    this.categoryFilter = "";
    this.draft = emptyDraft();
    this.busy = false;
    this.message = "";
    this.error = "";
  },

  async loadTraits() {
    const actorId = this._trActorId;
    if (!actorId) { return; }
    this.traitsLoading = true;
    this.traitsError = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/traits`, {},);
      if (this._trActorId !== actorId) { return; }
      const body = (await safeResponseJson(res,)) as PermanentTrait[];
      if (this._trActorId !== actorId) { return; }
      if (body === null) {
        throw new Error("Malformed JSON response",);
      }

      this.traits = Array.isArray(body,) ? body : [];
    } catch (error) {
      if (this._trActorId !== actorId) { return; }
      log.error("Failed to load traits", error instanceof Error ? error : undefined, {},);
      this.traitsError = getThrownErrorMessage(error, t("status.traitsLoadFailed",),);
    } finally {
      if (this._trActorId === actorId) { this.traitsLoading = false; }
    }
  },

  filteredTraits() {
    const q = this.search.trim().toLowerCase();
    return this.traits.filter((trait,) => {
      if (this.categoryFilter && trait.trait_category !== this.categoryFilter) { return false; }
      if (!q) { return true; }
      return trait.trait_name.toLowerCase().includes(q,) ||
        trait.trait_category.toLowerCase().includes(q,) ||
        String(trait.value,).toLowerCase().includes(q,);
    },);
  },

  startEdit(trait: PermanentTrait,) {
    this.draft = {
      category: trait.trait_category,
      name: trait.trait_name,
      value: String(trait.value ?? "",),
      editingName: trait.trait_name,
    };
  },

  cancelEdit() {
    this.draft = emptyDraft();
  },

  buildPayload() {
    return {
      trait_category: this.draft.category,
      trait_name: this.draft.name.trim(),
      value: this.draft.value,
    };
  },

  async save() {
    const actorId = this._trActorId;
    if (!actorId || this.busy) { return; }
    if (!this.draft.name.trim()) {
      this.error = t("status.traitsNameRequired",);
      return;
    }

    this.busy = true;
    this.error = "";
    this.message = "";
    try {
      const isEdit = this.draft.editingName !== null;
      const url = isEdit
        ? `/api/v1/actors/${actorId}/traits/${encodeURIComponent(this.draft.editingName!,)}`
        : `/api/v1/actors/${actorId}/traits`;

      const method = isEdit ? "PUT" : "POST";
      await apiFetch(url, {
        method,
        headers: { "Content-Type": "application/json", },
        body: jsonBody(this.buildPayload(),),
      },);

      if (this._trActorId !== actorId) { return; }

      this.message = t(isEdit ? "status.traitsUpdated" : "status.traitsCreated",);
      this.cancelEdit();
      await this.loadTraits();
    } catch (error) {
      if (this._trActorId !== actorId) { return; }
      log.error("Failed to save trait", error instanceof Error ? error : undefined, {},);
      this.error = getThrownErrorMessage(error, t("status.traitsSaveFailed",),);
    } finally {
      if (this._trActorId === actorId) { this.busy = false; }
    }
  },

  async remove(traitName: string,) {
    const actorId = this._trActorId;
    if (!actorId || this.busy || !traitName) { return; }
    this.busy = true;
    this.error = "";
    try {
      await apiFetch(
        `/api/v1/actors/${actorId}/traits/${encodeURIComponent(traitName,)}`,
        { method: "DELETE", },
      );

      if (this._trActorId !== actorId) { return; }

      this.message = t("status.traitsDeleted",);
      if (this.draft.editingName === traitName) { this.cancelEdit(); }
      await this.loadTraits();
    } catch (error) {
      if (this._trActorId !== actorId) { return; }
      log.error("Failed to delete trait", error instanceof Error ? error : undefined, {},);
      // 404 means the trait is already gone (idempotent delete).
      if ((error as { status?: number } | null)?.status === 404) {
        this.message = t("status.traitsDeleted",);
        if (this.draft.editingName === traitName) { this.cancelEdit(); }
        await this.loadTraits();
      } else {
        this.error = getThrownErrorMessage(error, t("status.traitsDeleteFailed",),);
      }
    } finally {
      if (this._trActorId === actorId) { this.busy = false; }
    }
  },

  describeCategory(category: string,) {
    return CATEGORY_LABELS[category] ?? category;
  },
};

/**
 * Build the Alpine scope for the permanent-traits panel.
 * @param actorId
 * @returns the traits panel state bound to the actor.
 */
export function actorTraitsFactory(actorId: string,): ActorTraitsState {
  const state = Object.create(actorTraits,) as ActorTraitsState;
  state._trActorId = null;
  state.traits = [];
  state.traitsLoading = false;
  state.traitsError = "";
  state.search = "";
  state.categoryFilter = "";
  state.draft = emptyDraft();
  state.busy = false;
  state.message = "";
  state.error = "";
  state.setActorId(actorId,);
  return state;
}

(globalThis as Record<string, unknown>).actorTraitsFactory = actorTraitsFactory;
// traits-panel.html iterates this constant in x-for expressions; Alpine
// resolves bare identifiers through globalThis, and the IIFE-wrapped bundle
// keeps module scopes private.
(globalThis as Record<string, unknown>).TRAIT_CATEGORIES = TRAIT_CATEGORIES;
