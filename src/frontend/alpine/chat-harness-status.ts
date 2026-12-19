// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Assistant-panel harness status (HWA-1).
 *
 * Lazy, manual-refresh only. Admins get a global summary; non-admins get only
 * their own pending permission asks (owner-scoped by the route). 401/403/503 =>
 * neutral unavailable state. No polling, no admin-data leak on 403 fallback.
 */

import {
  HarnessEscalationsResponse,
  HarnessPermissionsResponse,
  HarnessQueueResponse,
  HarnessRunsResponse,
} from "./admin-harness-schema";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import type { ChatState, } from "./types";
import { parseOr, } from "./validation";

type HarnessStatusMode = "idle" | "loading" | "admin" | "member" | "unavailable";

export interface HarnessAdminSummary {
  queueActive: number;
  queueCeiling: number | null;
  permissions: number;
  escalations: number;
  lastRun: string;
}

const EMPTY_QUEUE = { items: [], occupancy: { shared: { inUse: 0, ceiling: null, }, byProfile: [], }, } as const;
const EMPTY_ITEMS = { items: [], } as const;

function unavailable(status: number | undefined,): string {
  if (status === 401) { return t("harness.assistant.unauthorized",); }
  return t("harness.assistant.unavailable",);
}

interface HarnessStatusSlice {
  _harnessStatus: HarnessStatusMode;
  _harnessStatusNote: string;
  _harnessAdmin: HarnessAdminSummary | null;
  _harnessMemberAskCount: number;
  loadHarnessAssistantStatus(): Promise<void>;
  _loadMemberHarnessStatus(): Promise<void>;
}

export const chatHarnessStatus: HarnessStatusSlice & ThisType<HarnessStatusSlice & ChatState> = {
  _harnessStatus: "idle" as HarnessStatusMode,
  _harnessStatusNote: "" as string,
  _harnessAdmin: null as HarnessAdminSummary | null,
  _harnessMemberAskCount: 0 as number,

  /**
   * Load harness status for the Assistant tab. Manual/lazy only (no polling).
   * @returns {Promise<void>}
   */
  async loadHarnessAssistantStatus(): Promise<void> {
    if (this._harnessStatus === "loading") { return; }
    this._harnessStatus = "loading";
    this._harnessStatusNote = "";

    const opts = { headers: { Accept: "application/json", }, };
    try {
      const fetched = await Promise.allSettled([
        apiFetch("/api/v1/harness/queue", opts,),
        apiFetch("/api/v1/harness/permissions", opts,),
        apiFetch("/api/v1/harness/escalations", opts,),
        apiFetch("/api/v1/harness/runs?limit=1", opts,),
      ],);

      if (fetched.some((r,) => r.status === "rejected")) {
        this._harnessStatus = "unavailable";
        this._harnessAdmin = null;
        this._harnessMemberAskCount = 0;
        this._harnessStatusNote = t("harness.assistant.unavailable",);
        return;
      }

      const [queueRes, permsRes, escRes, runsRes,] = fetched.map((r,) =>
        (r as PromiseFulfilledResult<Response>).value
      ) as [Response, Response, Response, Response,];

      // Any 403 means the caller is not admin: drop admin-global data and
      // fall back to member-safe permissions-only view.
      if ([queueRes, permsRes, escRes, runsRes,].some((r,) => r.status === 403)) {
        await this._loadMemberHarnessStatus();
        return;
      }

      const statuses = [queueRes, permsRes, escRes, runsRes,].map((r,) => r.status);
      if (statuses.some((s,) => s === 401)) {
        this._harnessStatus = "unavailable";
        this._harnessAdmin = null;
        this._harnessMemberAskCount = 0;
        this._harnessStatusNote = t("harness.assistant.unauthorized",);
        return;
      }

      if (statuses.some((s,) => s === 503 || s >= 500 || s < 200 || s >= 300)) {
        this._harnessStatus = "unavailable";
        this._harnessAdmin = null;
        this._harnessMemberAskCount = 0;
        this._harnessStatusNote = t("harness.assistant.unavailable",);
        return;
      }

      const queueJson = await queueRes.json().catch(() => null);
      const permsJson = await permsRes.json().catch(() => null);
      const escJson = await escRes.json().catch(() => null);
      const runsJson = await runsRes.json().catch(() => null);

      const queue = parseOr(HarnessQueueResponse, queueJson, undefined,) ?? EMPTY_QUEUE;
      const perms = parseOr(HarnessPermissionsResponse, permsJson, undefined,) ?? EMPTY_ITEMS;
      const esc = parseOr(HarnessEscalationsResponse, escJson, undefined,) ?? EMPTY_ITEMS;
      const runs = parseOr(HarnessRunsResponse, runsJson, undefined,) ?? EMPTY_ITEMS;

      const byProfile = queue.occupancy?.byProfile ?? [];
      const queueActive = byProfile.reduce((n, p,) => n + (p.queued ?? 0) + (p.running ?? 0), 0,);
      const last = runs.items?.[0] as { result?: string; taskType?: string } | undefined;
      const lastRun = last
        ? `${last.taskType ?? "run"}: ${last.result ?? "unknown"}`
        : t("harness.assistant.noRuns",);

      this._harnessAdmin = {
        queueActive,
        queueCeiling: queue.occupancy?.shared?.ceiling ?? null,
        permissions: perms.items?.length ?? 0,
        escalations: esc.items?.length ?? 0,
        lastRun,
      };

      this._harnessMemberAskCount = 0;
      this._harnessStatus = "admin";
      this._harnessStatusNote = "";
    } catch (err) {
      this._harnessStatus = "unavailable";
      this._harnessAdmin = null;
      this._harnessMemberAskCount = 0;
      this._harnessStatusNote = unavailable((err as { status?: number } | null)?.status,);
    }
  },

  /**
   * Member-safe fallback: own pending permission asks only.
   * @returns {Promise<void>}
   */
  async _loadMemberHarnessStatus(): Promise<void> {
    try {
      const res = await apiFetch("/api/v1/harness/permissions", { headers: { Accept: "application/json", }, },);
      if (res.status === 401 || res.status === 503) {
        this._harnessStatus = "unavailable";
        this._harnessAdmin = null;
        this._harnessMemberAskCount = 0;
        this._harnessStatusNote = unavailable(res.status,);
        return;
      }

      if (res.status === 403 || !res.ok) {
        this._harnessStatus = "unavailable";
        this._harnessAdmin = null;
        this._harnessMemberAskCount = 0;
        this._harnessStatusNote = t("harness.assistant.unavailable",);
        return;
      }

      const perms = parseOr(HarnessPermissionsResponse, await res.json().catch(() => null), undefined,) ?? EMPTY_ITEMS;
      this._harnessMemberAskCount = perms.items?.length ?? 0;
      this._harnessAdmin = null;
      this._harnessStatus = "member";
      this._harnessStatusNote = t("harness.assistant.memberNote",);
    } catch (err) {
      this._harnessStatus = "unavailable";
      this._harnessAdmin = null;
      this._harnessMemberAskCount = 0;
      this._harnessStatusNote = unavailable((err as { status?: number } | null)?.status,);
    }
  },
};
