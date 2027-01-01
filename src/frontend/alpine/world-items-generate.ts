// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** World Items generate/preview mixin — preview-driven procedural item
 * generation for a world's edit page, split out of `world-items.ts`.
 */
import { safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { WorldEditState, } from "./world-types";

export interface ItemGenerationPreview {
  world_id: string;
  name: string;
  category: string;
  rarity: string;
  value: number;
  weight: number;
  name_conflict: boolean;
}

export interface WorldItemsGenerateState {
  showGenerateForm: boolean;
  genCategory: string;
  genRarity: string;
  genCount: number;
  genSeed: string;
  previewItems: ItemGenerationPreview[];
  previewingItems: boolean;
  confirmingItems: boolean;
  previewBody: Record<string, unknown> | null;
  buildGenerateBody(): Record<string, unknown>;
  previewGenerate(): Promise<void>;
  confirmGenerateItems(): Promise<void>;
}

export const worldItemsGenerate:
  & WorldItemsGenerateState
  & ThisType<WorldEditState & WorldItemsGenerateState> = {
    showGenerateForm: false,
    genCategory: "",
    genRarity: "",
    genCount: 3,
    genSeed: "",
    previewItems: [],
    previewingItems: false,
    confirmingItems: false,
    previewBody: null,

    buildGenerateBody() {
      const body: Record<string, unknown> = { count: Number(this.genCount,) || 1, };
      if (this.genCategory) { body.category = this.genCategory; }
      if (this.genRarity) { body.rarity = this.genRarity; }
      const seed = this.genSeed.trim();
      if (seed) { body.seed = seed; }
      return body;
    },

    async previewGenerate() {
      if (!this.genSeed.trim()) {
        // Persist generates a fresh server-side seed when omitted, so pin one here
        // to keep the preview and the confirm call on the same deterministic seed.
        this.genSeed = globalThis.crypto.randomUUID();
      }

      const body = this.buildGenerateBody();
      this.previewingItems = true;
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/generate-preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(body,),
        },);

        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.previewItems = Array.from(data.items || [], (it: Record<string, unknown>,) => ({
            world_id: String(it.world_id ?? this.worldId,),
            name: String(it.name ?? "",),
            category: String(it.category ?? "other",),
            rarity: String(it.rarity ?? "common",),
            value: Number(it.value,) || 0,
            weight: Number(it.weight,) || 0,
            name_conflict: Boolean(it.name_conflict,),
          }),);

          this.previewBody = body;
        } else {
          const err = await safeResponseJson(res,) as any;
          this.previewItems = [];
          this.previewBody = null;
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.error || err.message || t("toasts.failedCreateItem",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }

      this.previewingItems = false;
    },

    async confirmGenerateItems() {
      if (!this.previewBody) { return; }
      this.confirmingItems = true;
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(this.previewBody,),
        },);

        if (res.ok) {
          this.previewItems = [];
          this.previewBody = null;
          this.showGenerateForm = false;
          showToast("success", t("toasts.itemCreated",),);
          await this.loadItems();
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.error || err.message || t("toasts.failedCreateItem",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }

      this.confirmingItems = false;
    },
  };
