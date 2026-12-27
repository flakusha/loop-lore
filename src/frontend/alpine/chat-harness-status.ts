// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Assistant-panel harness status (HWA-1).
 *
 * Lazy, manual-refresh only. Admins get a global summary; non-admins get only
 * their own pending permission asks (owner-scoped by the route). 401/403/503 =>
 * neutral unavailable state. No polling, no admin-data leak on 403 fallback.
 */

import { type Static, Type, } from "@sinclair/typebox";
import {
  buildPermissionRows,
  type HarnessPermissionRow,
  PERMISSIONS_URL,
} from "./admin-harness-permissions";
import {
  HarnessEscalationsResponse,
  HarnessPendingPermissionSchema,
  HarnessPermissionDecisionResponse,
  HarnessPermissionsResponse,
  HarnessQueueResponse,
  HarnessRunsResponse,
} from "./admin-harness-schema";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import type { ChatState, } from "./types";
import { parseOr, } from "./validation";

type HarnessStatusMode = "idle" | "loading" | "admin" | "member" | "unavailable";
type MemberPermissionDecision = "approve" | "deny";

/**
 * A pending ask as the member route serves it: the shared wire shape plus the
 * owner the queue entry carries (the server filters non-owners before reply,
 * and the browser re-checks it so a foreign ask is never rendered).
 */
const MemberPendingPermissionSchema = Type.Intersect([
  HarnessPendingPermissionSchema,
  Type.Object({ ownerUserId: Type.Optional(Type.Union([Type.String({},), Type.Null(),],),), },),
],);

const MemberPermissionsResponse = Type.Object({ items: Type.Array(MemberPendingPermissionSchema,), },);
type MemberPendingPermission = Static<typeof MemberPendingPermissionSchema>;

function ownAsks(items: MemberPendingPermission[],): MemberPendingPermission[] {
  const me = typeof globalThis.__USER_ID === "string" ? globalThis.__USER_ID : null;
  return items.filter((item,) => {
    if (item.ownerUserId === undefined) { return true; }
    return me !== null && item.ownerUserId === me;
  },);
}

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

function isForbiddenRejection(result: PromiseSettledResult<Response>,): boolean {
  return result.status === "rejected" &&
    ((result.reason as { status?: number } | null)?.status === 403);
}

type HarnessUnavailableState = Pick<
  HarnessStatusSlice,
  | "_harnessStatus"
  | "_harnessStatusNote"
  | "_harnessAdmin"
  | "_harnessMemberAskCount"
  | "_harnessMemberPerms"
>;

function markUnavailable(state: HarnessUnavailableState, note: string,): void {
  state._harnessStatus = "unavailable";
  state._harnessAdmin = null;
  state._harnessMemberAskCount = 0;
  state._harnessMemberPerms = [];
  state._harnessStatusNote = note;
}

interface HarnessStatusSlice {
  _harnessStatus: HarnessStatusMode;
  _harnessStatusNote: string;
  _harnessAdmin: HarnessAdminSummary | null;
  _harnessMemberAskCount: number;
  _harnessMemberPerms: HarnessPermissionRow[];
  _harnessMemberDecidingId: string;
  _harnessMemberDecisionError: string;
  loadHarnessAssistantStatus(): Promise<void>;
  _loadMemberHarnessStatus(): Promise<void>;
  answerHarnessMemberPermission(id: string, decision: MemberPermissionDecision,): Promise<void>;
}

export const chatHarnessStatus: HarnessStatusSlice & ThisType<HarnessStatusSlice & ChatState> = {
  _harnessStatus: "idle" as HarnessStatusMode,
  _harnessStatusNote: "" as string,
  _harnessAdmin: null as HarnessAdminSummary | null,
  _harnessMemberAskCount: 0 as number,
  _harnessMemberPerms: [] as HarnessPermissionRow[],
  _harnessMemberDecidingId: "" as string,
  _harnessMemberDecisionError: "" as string,

  /**
   * Load harness status for the Assistant tab. Manual/lazy only (no polling).
   * @returns {Promise<void>}
   */
  async loadHarnessAssistantStatus(): Promise<void> {
    if (this._harnessStatus === "loading") { return; }
    // Once the caller is known to be a member, reuse the member path directly.
    if (this._harnessStatus === "member") {
      await this._loadMemberHarnessStatus();
      return;
    }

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

      // apiFetch throws non-2xx with the HTTP status attached; a 403 on any
      // admin endpoint means the caller is a member, not that the API is down.
      if (fetched.some(isForbiddenRejection,)) {
        await this._loadMemberHarnessStatus();
        return;
      }

      if (fetched.some((r,) => r.status === "rejected")) {
        markUnavailable(this, t("harness.assistant.unavailable",),);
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
        markUnavailable(this, t("harness.assistant.unauthorized",),);
        return;
      }

      if (statuses.some((s,) => s === 503 || s >= 500 || s < 200 || s >= 300)) {
        markUnavailable(this, t("harness.assistant.unavailable",),);
        return;
      }

      const bodyResults = await Promise.allSettled([
        queueRes.json(),
        permsRes.json(),
        escRes.json(),
        runsRes.json(),
      ],);

      // A rejected body read (malformed JSON) degrades to null, exactly like
      // the previous per-body `.catch(() => null)`.
      const bodyOrNull = (r: PromiseSettledResult<unknown>,): unknown => r.status === "fulfilled" ? r.value : null;

      const [queueJson, permsJson, escJson, runsJson,] = bodyResults.map(
        bodyOrNull,
      ) as [unknown, unknown, unknown, unknown,];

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
      this._harnessMemberPerms = [];
      this._harnessStatus = "admin";
      this._harnessStatusNote = "";
    } catch (err) {
      markUnavailable(this, unavailable((err as { status?: number } | null)?.status,),);
    }
  },

  /**
   * Member-safe fallback: own pending permission asks only.
   * @returns {Promise<void>}
   */
  async _loadMemberHarnessStatus(): Promise<void> {
    try {
      const res = await apiFetch(PERMISSIONS_URL, { headers: { Accept: "application/json", }, },);
      if (res.status === 401 || res.status === 503) {
        markUnavailable(this, unavailable(res.status,),);
        return;
      }

      if (res.status === 403 || !res.ok) {
        markUnavailable(this, t("harness.assistant.unavailable",),);
        return;
      }

      const parsed = parseOr(MemberPermissionsResponse, await res.json().catch(() => null), undefined,);
      const rows = buildPermissionRows(ownAsks(parsed?.items ?? [],),);
      this._harnessMemberPerms = rows;
      this._harnessMemberAskCount = rows.length;
      this._harnessMemberDecisionError = "";
      this._harnessAdmin = null;
      this._harnessStatus = "member";
      this._harnessStatusNote = t("harness.assistant.memberNote",);
    } catch (err) {
      markUnavailable(this, unavailable((err as { status?: number } | null)?.status,),);
    }
  },

  /**
   * Approve or deny one of the caller's own pending asks, then reload the list
   * and count from the server. A failed decision leaves the list untouched.
   * @param id - the pending ask's id
   * @param decision - approve or deny (sends allow_once / reject_once)
   * @returns {Promise<void>}
   */
  async answerHarnessMemberPermission(
    id: string,
    decision: MemberPermissionDecision,
  ): Promise<void> {
    if (this._harnessMemberDecidingId !== "") { return; }
    this._harnessMemberDecidingId = id;
    this._harnessMemberDecisionError = "";
    try {
      const res = await apiFetch(`${PERMISSIONS_URL}/${encodeURIComponent(id,)}/${decision}`, {
        headers: { Accept: "application/json", },
        method: "POST",
      },);

      const body = parseOr(
        HarnessPermissionDecisionResponse,
        await res.json().catch(() => null),
        undefined,
      );

      if (!body?.ok) {
        this._harnessMemberDecisionError = t("harness.permissions.decideFailed",);
        return;
      }

      await this._loadMemberHarnessStatus();
    } catch {
      this._harnessMemberDecisionError = t("harness.permissions.decideFailed",);
    } finally {
      this._harnessMemberDecidingId = "";
    }
  },
};
