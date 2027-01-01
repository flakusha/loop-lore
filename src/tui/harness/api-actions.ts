// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness TUI mutating route functions: permission/escalation decisions,
 * queue enqueue/cancel and settings save, thin over ./api-fetch.
 */
import { API_BASE, } from "../chat";
import { buildResult, type HarnessFetchResult, postAction, } from "./api-fetch";
import type {
  EscalationDecisionResponse,
  HarnessSettingsPatch,
  PermissionDecision,
  PermissionDecisionResponse,
  QueueCancelResponse,
  QueueEnqueuePayload,
  QueueEnqueueResponse,
  QueueTurnInput,
  SettingsView,
} from "./api-types";

/** The acknowledgement body both decision POSTs share. */
interface OkResponse {
  ok: boolean;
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
  return buildResult(await postAction<OkResponse>(url, sessionToken,),);
}

/**
 * Enqueue one harness turn. The body follows the admin panel's canonical
 * payload type; profile, prompt, chat and actor are the only required fields
 * and the route owns every other decision.
 * @param payload - the canonical enqueue body
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the accepted batch
 */
export async function enqueueQueueTurn(
  payload: QueueEnqueuePayload,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<QueueEnqueueResponse>> {
  return buildResult(
    await postAction<QueueEnqueueResponse>(`${API_BASE}/api/v1/harness/queue`, sessionToken, payload,),
  );
}

/**
 * Enqueue one or more turns as a batch (dev-compatible wrapper).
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
    await postAction<QueueEnqueueResponse>(`${API_BASE}/api/v1/harness/queue`, sessionToken, body,),
  );
}

/**
 * Cancel one queued turn — the route refuses turns that already started.
 * @param id - the turn row id
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the cancellation acknowledgement
 */
export async function cancelQueueTurn(
  id: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<QueueCancelResponse>> {
  const url = `${API_BASE}/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/cancel`;
  return buildResult(await postAction<OkResponse>(url, sessionToken,),);
}

/**
 * Move one still-queued turn to a new priority — the queue claims
 * highest-priority first.
 * @param id - the turn row id
 * @param priority - the new priority (higher claims sooner)
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the acknowledgement
 */
export async function setQueueTurnPriority(
  id: string,
  priority: number,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<QueueCancelResponse>> {
  const url = `${API_BASE}/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/priority`;
  return buildResult(await postAction<OkResponse>(url, sessionToken, { priority, },),);
}

/**
 * Interrupt one turn — unlike {@link cancelQueueTurn} this also stops a
 * running turn owned by another instance.
 * @param id - the turn row id
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the interruption acknowledgement
 */
export async function interruptQueueTurn(
  id: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<QueueCancelResponse>> {
  const url = `${API_BASE}/api/v1/harness/queue/turns/${encodeURIComponent(id,)}/interrupt`;
  return buildResult(await postAction<OkResponse>(url, sessionToken,),);
}

/**
 * Decide one escalation request — approving grants one later root change.
 * @param id - the request row id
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
  return buildResult(await postAction<OkResponse>(url, sessionToken,),);
}

/**
 * Save harness settings; omitted fields are not written (dev-compatible wrapper).
 * @param patch - the fields to change
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the settings view after the save
 */
export async function saveSettings(
  patch: HarnessSettingsPatch,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SettingsView>> {
  return buildResult(
    await postAction<SettingsView>(`${API_BASE}/api/v1/harness/settings`, sessionToken, patch, "PUT",),
  );
}

/** Redacted profile changes the CRUD routes accept (no credential fields). */
export interface HarnessProfileChanges {
  flavor?: string;
  transport?: "acp";
  tiers?: Record<string, { model: string; capabilities: ("tools" | "thinking")[] }>;
  enabled?: boolean;
  tosGrayzoneAcknowledged?: boolean;
}

/**
 * Add one harness profile with the redacted field set the web form exposes.
 * @param name - new profile name
 * @param changes - redacted fields to store
 * @param sessionToken - admin session token
 * @returns the refreshed settings view, or the server's refusal message
 */
export async function addSettingsProfile(
  name: string,
  changes: HarnessProfileChanges,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SettingsView>> {
  const raw = await postAction<SettingsView>(
    `${API_BASE}/api/v1/harness/settings/profiles`,
    sessionToken,
    { action: "add", name, changes, },
    "POST",
  );

  return buildResult(raw,);
}

/**
 * Edit one harness profile's redacted fields; the server re-validates before
 * any write.
 * @param name - profile name
 * @param changes - redacted fields to merge
 * @param sessionToken - admin session token
 * @returns the refreshed settings view, or the server's refusal message
 */
export async function editSettingsProfile(
  name: string,
  changes: HarnessProfileChanges,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SettingsView>> {
  const raw = await postAction<SettingsView>(
    `${API_BASE}/api/v1/harness/settings/profiles/${encodeURIComponent(name,)}`,
    sessionToken,
    { action: "edit", name, changes, },
    "PUT",
  );

  return buildResult(raw,);
}

/**
 * Delete one DB-only harness profile; a file-backed profile is refused by the
 * server with an actionable message.
 * @param name - profile name
 * @param sessionToken - admin session token
 * @returns the refreshed settings view, or the server's refusal message
 */
export async function deleteSettingsProfile(
  name: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SettingsView>> {
  const raw = await postAction<SettingsView>(
    `${API_BASE}/api/v1/harness/settings/profiles/${encodeURIComponent(name,)}`,
    sessionToken,
    undefined,
    "DELETE",
  );

  return buildResult(raw,);
}
