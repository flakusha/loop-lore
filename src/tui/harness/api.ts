// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 350

import type { Static, } from "@sinclair/typebox";
import type {
  HarnessEscalationDecisionResponse,
  HarnessEscalationsResponse,
  HarnessPendingPermission,
  HarnessPermissionDecisionResponse,
  HarnessPermissionsView,
  HarnessQueueCancelResponse,
  HarnessQueueEnqueueResponse,
  HarnessQueueResponse,
  HarnessSandboxFilesSchema,
  HarnessSettingsView,
} from "../../frontend/alpine/admin-harness-schema";
import { jsonParseOr, safeFetch as _realFetch, safeJsonStringify, } from "../../utils";
import { API_BASE, } from "../chat";
import type { HarnessProfileUsage, HarnessRunDetail, HarnessRunSummary, HarnessStats, } from "./types";

export { API_BASE, } from "../chat";

/**
 * The permission wire shapes are derived from the server's schemas (the same
 * module the routes and the web surface use), so the TUI cannot drift from
 * the API: no field name is restated here.
 */
export type PendingPermission = HarnessPendingPermission;
export type PendingPermissionsResponse = HarnessPermissionsView;
export type PermissionDecisionResponse = Static<typeof HarnessPermissionDecisionResponse>;

/** The two decisions the queue accepts (one-shot allow / one-shot reject). */
export type PermissionDecision = "approve" | "deny";

/**
 * Discriminated result for harness API calls. Named `HarnessFetchResult` so it
 * does not collide with the server's run-result union re-exported by ./types.
 */
export type HarnessFetchResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };
let _fetch = _realFetch;

export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** The raw result of a harness API call, before the public shape is derived. */
type RawFetchResult<T,> = { ok: boolean; data?: T; error?: Error; serverMessage?: string; status?: number };

function buildResult<T,>(result: RawFetchResult<T>,): HarnessFetchResult<T> {
  if (!result.ok) {
    if (result.status === 403) {
      return { ok: false, error: "admin only", status: 403, };
    }

    // The harness runtime may not be composed at all (ACP integration
    // disabled); the server's message wins when it sent one.
    if (result.status === 503) {
      return { ok: false, error: result.serverMessage ?? "harness runtime not composed", status: 503, };
    }

    // The server's message says WHY (the ask is gone, the harness refused the
    // decision); the transport error and then the status are the fallbacks.
    return {
      ok: false,
      error: result.serverMessage ?? result.error?.message ?? `HTTP ${result.status}`,
      status: result.status,
    };
  }

  return { ok: true, data: result.data as T, };
}

async function doFetch<T,>(
  url: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<T>> {
  const result = await _fetch<T>(url, {
    method: "GET",
    auth: sessionToken ? { sessionToken, } : undefined,
    handle401: false,
  },);

  return buildResult(result,);
}

/**
 * Load recent harness runs.
 * @param limit - max number of runs to return
 * @param sessionToken - admin session token
 * @returns the fetch result carrying up to `limit` run summaries
 */
export async function loadRuns(
  limit: number,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<{ items: HarnessRunSummary[] }>> {
  const url = `${API_BASE}/api/v1/harness/runs?limit=${encodeURIComponent(String(limit,),)}`;
  return doFetch(url, sessionToken,);
}

/**
 * Load full detail for a single run.
 * @param runId
 * @param sessionToken - admin session token
 * @returns the fetch result carrying that run's full detail
 */
export async function loadRunDetail(
  runId: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<HarnessRunDetail>> {
  const url = `${API_BASE}/api/v1/harness/runs/${encodeURIComponent(runId,)}`;
  return doFetch(url, sessionToken,);
}

/**
 * Load harness stats summary.
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the aggregate stats summary
 */
export async function loadStats(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<HarnessStats>> {
  const url = `${API_BASE}/api/v1/harness/stats`;
  return doFetch(url, sessionToken,);
}

/**
 * Load the unified usage rows (ledger windows + caps + breaker state).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the shared usage view
 */
export async function loadUsage(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<{ items: HarnessProfileUsage[] }>> {
  return doFetch(`${API_BASE}/api/v1/harness/usage`, sessionToken,);
}

/**
 * Load the pending permission queue (oldest ask first).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the parked asks
 */
export async function loadPendingPermissions(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<PendingPermissionsResponse>> {
  const url = `${API_BASE}/api/v1/harness/permissions`;
  return doFetch(url, sessionToken,);
}

/**
 * Decide one parked permission ask.
 *
 * The decision POST reads the error body itself: `safeFetch` drops the body of
 * a non-2xx response, and the server's message is what tells the operator
 * whether the ask is gone or the harness refused the decision — the same
 * reason `chat-create-api.ts` posts with a raw fetch.
 * @param id - the queue-assigned ask id
 * @param decision - `approve` (allow_once) or `deny` (reject_once)
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the decision acknowledgement
 */
export async function decidePermission(
  id: string,
  decision: PermissionDecision,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<PermissionDecisionResponse>> {
  const url = `${API_BASE}/api/v1/harness/permissions/${encodeURIComponent(id,)}/${decision}`;
  return buildResult(await sendJson<PermissionDecisionResponse>(url, "POST", sessionToken,),);
}

/**
 * Write through a raw fetch so the server's refusal message survives a
 * non-2xx response (`safeFetch` drops that body).
 * @param url - the endpoint
 * @param method - POST for decisions/enqueue/cancel, PUT for settings
 * @param sessionToken - admin session token
 * @param body - JSON body; omitted for bodyless decisions and cancellations
 * @returns the raw fetch result: the body on success, the message on failure
 */
async function sendJson<T,>(
  url: string,
  method: "POST" | "PUT",
  sessionToken: string | undefined,
  body?: unknown,
): Promise<RawFetchResult<T>> {
  let encodedBody: string | undefined;
  if (body !== undefined) {
    const encoded = safeJsonStringify(body,);
    if (!encoded.ok) { return { ok: false, error: encoded.error, }; }
    encodedBody = encoded.value;
  }

  let response: Response;
  let text: string;
  try {
    // eslint-disable-next-line no-restricted-syntax -- raw Response: safeFetch drops the error body for non-2xx.
    response = await fetch(url, {
      method,
      headers: {
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}`, } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json", }),
      },
      ...(encodedBody === undefined ? {} : { body: encodedBody, }),
      signal: AbortSignal.timeout(30000,),
    },);

    text = await response.text();
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error,),), };
  }

  if (!response.ok) {
    // The error body carries the server's message (src/routes/http-utils/errors.ts:57).
    const message = bodyObject(text,)?.["error"];
    const serverMessage = typeof message === "string" ? message : undefined;
    return {
      ok: false,
      error: new Error(serverMessage ?? `HTTP ${response.status}`,),
      serverMessage,
      status: response.status,
    };
  }

  const parsed = bodyObject(text,);
  return { ok: true, data: (parsed as T | null) ?? ({ ok: true, } as T), status: response.status, };
}

/**
 * The response body as an object, when it is one.
 * @param text - the raw response body
 * @returns the body, or null when it is not a JSON object (a literal `null`,
 *   a bare scalar, or a body that is not JSON at all).
 */
function bodyObject(text: string,): Record<string, unknown> | null {
  const parsed = jsonParseOr<unknown>(text, null,);
  if (typeof parsed !== "object" || parsed === null) { return null; }

  return parsed as Record<string, unknown>;
}

export type QueueResponse = Static<typeof HarnessQueueResponse>;
export type QueuedTurn = QueueResponse["items"][number];
export type QueueEnqueueResponse = Static<typeof HarnessQueueEnqueueResponse>;
export type QueueCancelResponse = Static<typeof HarnessQueueCancelResponse>;
export type EscalationsResponse = Static<typeof HarnessEscalationsResponse>;
export type Escalation = EscalationsResponse["items"][number];
export type EscalationDecisionResponse = Static<typeof HarnessEscalationDecisionResponse>;
export type SandboxFiles = Static<typeof HarnessSandboxFilesSchema>;

/** One enqueue input; the route validates the model, principal and worktree. */
export interface QueueTurnInput {
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  turnKey?: string;
  model?: string;
  priority?: number;
  deadline?: string;
  worktreeRef?: string;
}

/** Settings patch; omitted fields are left untouched by the server. */
export interface HarnessSettingsPatch {
  enabled?: boolean;
  acknowledgements?: Record<string, boolean>;
  repoAccessEnabled?: boolean;
}

/**
 * List harness turns, newest first.
 * @param limit - optional row cap
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the turns and live occupancy
 */
export async function loadQueue(
  limit: number | undefined,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<QueueResponse>> {
  const suffix = limit === undefined ? "" : `?limit=${encodeURIComponent(String(limit,),)}`;
  return doFetch(`${API_BASE}/api/v1/harness/queue${suffix}`, sessionToken,);
}

/**
 * Enqueue one or more turns as a batch.
 * @param turns - the turns to queue
 * @param sessionToken - admin session token
 * @param batchId - optional caller-supplied batch id
 * @returns the fetch result carrying the accepted turn ids
 */
export async function enqueueTurns(
  turns: QueueTurnInput[],
  sessionToken: string | undefined,
  batchId?: string,
): Promise<HarnessFetchResult<QueueEnqueueResponse>> {
  const body = batchId === undefined ? { turns, } : { turns, batchId, };
  return buildResult(
    await sendJson<QueueEnqueueResponse>(`${API_BASE}/api/v1/harness/queue`, "POST", sessionToken, body,),
  );
}

/**
 * Cancel a turn that has not started. The route owns the queued-only rule.
 * @param id - the queued turn id
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the cancellation acknowledgement
 */
export async function cancelQueueTurn(
  id: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<QueueCancelResponse>> {
  const url = `${API_BASE}/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/cancel`;
  return buildResult(await sendJson<QueueCancelResponse>(url, "POST", sessionToken,),);
}

/**
 * List the pending repo-access escalations (oldest first).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the parked requests
 */
export async function loadEscalations(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<EscalationsResponse>> {
  return doFetch(`${API_BASE}/api/v1/harness/escalations`, sessionToken,);
}

/**
 * Approve or deny one escalation. No request is auto-approved.
 * @param id - the escalation id
 * @param decision - `approve` or `deny`
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the decision acknowledgement
 */
export async function decideEscalation(
  id: string,
  decision: PermissionDecision,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<EscalationDecisionResponse>> {
  const url = `${API_BASE}/api/v1/harness/escalations/${encodeURIComponent(id,)}/${decision}`;
  return buildResult(await sendJson<EscalationDecisionResponse>(url, "POST", sessionToken,),);
}

/**
 * Read the harness master switch and per-profile ToS acknowledgements.
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the settings view
 */
export async function loadSettings(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<HarnessSettingsView>> {
  return doFetch(`${API_BASE}/api/v1/harness/settings`, sessionToken,);
}

/**
 * Save harness settings; omitted fields are not written.
 * @param patch - the fields to change
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the settings view after the save
 */
export async function saveSettings(
  patch: HarnessSettingsPatch,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<HarnessSettingsView>> {
  return buildResult(
    await sendJson<HarnessSettingsView>(`${API_BASE}/api/v1/harness/settings`, "PUT", sessionToken, patch,),
  );
}

/**
 * List one level of a run's sandbox tree (the route's read-only file surface).
 * @param runId - the run whose sandbox is listed
 * @param relPath - repo-relative directory inside the sandbox, "" for the root
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the directory entries
 */
export async function loadRunFiles(
  runId: string,
  relPath: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SandboxFiles>> {
  const url = `${API_BASE}/api/v1/harness/runs/${encodeURIComponent(runId,)}/files?path=${
    encodeURIComponent(relPath,)
  }`;

  return doFetch(url, sessionToken,);
}
