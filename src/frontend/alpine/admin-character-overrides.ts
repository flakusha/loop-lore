// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin character overrides page ──
// Speaks the JSON contract in src/routes/admin-character-overrides.ts
// (mounted at /api/v1/admin via src/routes/v1/admin-surface.ts):
//   GET    /api/v1/admin/character-overrides
//   GET    /api/v1/admin/actors/:actorId/overrides
//   POST   /api/v1/admin/actors/:actorId/overrides
//   DELETE /api/v1/admin/character-overrides/:overrideId
// The backend has no GET-by-id and no update endpoint: "detail" is the
// row already loaded in the list, and edits are create+delete.

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

const BASE = "/api/v1/admin";

export interface CharacterOverrideRow {
  id: string;
  actor_id: string;
  admin_id: string;
  action: string;
  visibility_override: string | null;
  license_override: string | null;
  reason: string | null;
  expires_at: string | null;
  created_at: string;
}

export const OVERRIDE_ACTIONS = ["ban", "approve", "restrict", "restore",] as const;
export const OVERRIDE_VISIBILITIES = ["none", "private", "unlisted", "public",] as const;
export const OVERRIDE_LICENSES = ["cc0", "cc_by", "cc_by_sa", "cc_by_nc", "proprietary", "custom",] as const;

export function createCharacterOverridesPage() {
  return {
    ovOverrides: [] as CharacterOverrideRow[],
    ovActorId: "",
    ovSelected: null as CharacterOverrideRow | null,
    ovAction: "ban" as string,
    ovVisibility: "",
    ovLicense: "",
    ovReason: "",
    ovExpiresAt: "",
    ovBusy: false,
    ovStatus: "",
    ovError: "",

    /**
     * @returns {Promise<void>}
     */
    async init() {
      const search = globalThis.location?.search ?? "";
      this.ovActorId = new URLSearchParams(search,).get("actorId",) ?? "";
      await (this.ovActorId.trim() ? this.loadForActor() : this.loadAll());
    },

    /**
     * @returns {Promise<void>}
     */
    async loadAll() {
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/character-overrides`,);
        this.ovOverrides = await this.readRows(res,);
      },);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadForActor() {
      if (!this.ovActorId.trim()) { return; }
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/actors/${encodeURIComponent(this.ovActorId.trim(),)}/overrides`,);
        this.ovOverrides = await this.readRows(res,);
      },);
    },

    /**
     * Backend list responses are bare arrays (jsonResponse passes arrays
     * through); tolerate a `{ data }` envelope so a future contract change
     * does not silently blank the panel.
     * @param {Response} res
     * @returns {Promise<CharacterOverrideRow[]>}
     */
    async readRows(res: Response,) {
      const d = await safeResponseJson(res,) as CharacterOverrideRow[] | { data?: CharacterOverrideRow[] } | null;
      if (d === null) { throw new Error("Malformed JSON response",); }
      return Array.isArray(d,) ? d : d.data ?? [];
    },

    /**
     * @param {string} overrideId
     * @returns {void}
     */
    selectOverride(overrideId: string,) {
      this.ovSelected = this.ovOverrides.find((o,) => o.id === overrideId) ?? null;
    },

    /**
     * @returns {Promise<void>}
     */
    async createOverride() {
      const actorId = this.ovActorId.trim();
      if (!actorId || !this.ovAction.trim()) { return; }
      await this.run(async () => {
        const body: Record<string, string> = { action: this.ovAction.trim(), };
        if (this.ovVisibility.trim()) { body.visibility_override = this.ovVisibility.trim(); }
        if (this.ovLicense.trim()) { body.license_override = this.ovLicense.trim(); }
        if (this.ovReason.trim()) { body.reason = this.ovReason.trim(); }
        if (this.ovExpiresAt.trim()) { body.expires_at = this.ovExpiresAt.trim(); }
        await apiFetch(`${BASE}/actors/${encodeURIComponent(actorId,)}/overrides`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(body,),
        },);

        await this.loadForActor();
        this.ovStatus = t("admin.characterOverrides.created",);
      },);
    },

    /**
     * @param {string} overrideId
     * @returns {Promise<void>}
     */
    async deleteOverride(overrideId: string,) {
      if (!overrideId) { return; }
      await this.run(async () => {
        await apiFetch(`${BASE}/character-overrides/${encodeURIComponent(overrideId,)}`, { method: "DELETE", },);
        if (this.ovSelected?.id === overrideId) { this.ovSelected = null; }
        await (this.ovActorId.trim() ? this.loadForActor() : this.loadAll());
        this.ovStatus = t("admin.characterOverrides.deleted",);
      },);
    },

    /**
     * @param {() => Promise<void>} fn
     * @returns {Promise<void>}
     */
    async run(fn: () => Promise<void>,) {
      this.ovBusy = true;
      this.ovError = "";
      this.ovStatus = "";
      try {
        await fn();
      } catch (error) {
        this.ovError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      } finally {
        this.ovBusy = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).characterOverridesPage = createCharacterOverridesPage;
