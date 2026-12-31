// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 273

/**
 * Headless harness read/operator surface behind `lolo harness`. Only existing
 * v1 endpoints are called; mutations require `--yes` at the CLI dispatch, and
 * nothing here boots the TUI or writes config.
 */

import {
  call,
  type HarnessListOptions,
  type HarnessOptions,
  type HarnessTargetOptions,
} from "./harness-client";
import type { HeadlessResult, } from "./headless";
export { setHarnessFetch, } from "./harness-client";
export type { HarnessListOptions, HarnessOptions, HarnessTargetOptions, } from "./harness-client";
export { decideHarnessPermission, } from "./harness-permissions";

/**
 * @param options - token/base resolution plus optional run filters.
 * @returns the harness run summaries.
 */
export function harnessRuns(options: HarnessListOptions = {},): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (
    const [key, value,] of [
      ["limit", options.limit,],
      ["taskType", options.taskType,],
      ["result", options.result,],
      ["turnId", options.turnId,],
      ["model", options.model,],
      ["profile", options.profile,],
    ] as const
  ) {
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return call(`/api/v1/harness/runs${query ? `?${query}` : ""}`, options,);
}

/**
 * @param options - token/base resolution and the run id.
 * @returns one harness run detail.
 */
export function harnessRun(
  options: HarnessOptions & { runId: string },
): Promise<HeadlessResult<unknown>> {
  return call(`/api/v1/harness/runs/${encodeURIComponent(options.runId,)}`, options,);
}

/**
 * @param options - token/base resolution.
 * @returns harness run totals by result/task type.
 */
export function harnessStats(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/stats", options,);
}

/**
 * @param options - token/base resolution.
 * @returns per-profile usage windows and breaker state.
 */
export function harnessUsage(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/usage", options,);
}

/**
 * @param options - token/base resolution.
 * @returns pending harness permission asks visible to this principal.
 */
export function harnessPermissions(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/permissions", options,);
}

/**
 * @param options - token/base resolution plus optional queue filters.
 * @returns queued turns and queue occupancy.
 */
export function harnessQueue(options: HarnessListOptions = {},): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (
    const [key, value,] of [
      ["limit", options.limit,],
      ["batchId", options.batchId,],
      ["status", options.status,],
    ] as const
  ) {
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return call(`/api/v1/harness/queue${query ? `?${query}` : ""}`, options,);
}

/**
 * @param options - token/base resolution.
 * @returns pending root-change escalation requests (no auto-approval).
 */
export function harnessEscalations(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/escalations", options,);
}

/**
 * @param options - token/base resolution and the queued turn id.
 * @returns the server's cancel acknowledgement.
 */
export function cancelQueueTurn(
  options: HarnessTargetOptions,
): Promise<HeadlessResult<unknown>> {
  return call(`/api/v1/harness/queue/turns/${encodeURIComponent(options.id,)}/cancel`, options, "POST",);
}

/**
 * @param options - token/base resolution, escalation id and admin decision.
 * @returns the server's decision acknowledgement.
 */
export function decideEscalation(
  options: HarnessTargetOptions & { decision: "approve" | "deny" },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/escalations/${encodeURIComponent(options.id,)}/${options.decision}`,
    options,
    "POST",
  );
}

/** One harness queue turn to enqueue. */
export interface HarnessEnqueueTurn {
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  turnKey?: string;
  personaId?: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "max";
  priority?: number;
  deadline?: string;
  worktreeRef?: string;
}

/**
 * @param options - token/base resolution and enqueue payload.
 * @returns the server's accepted batch/turn ids.
 */
export function enqueueHarnessTurn(
  options: HarnessOptions & { turns: HarnessEnqueueTurn[]; batchId?: string },
): Promise<HeadlessResult<unknown>> {
  const body: Record<string, unknown> = { turns: options.turns, };
  if (options.batchId !== undefined) { body.batchId = options.batchId; }
  return call("/api/v1/harness/queue", options, "POST", body,);
}

/**
 * @param options - token/base resolution, queued turn id and new priority.
 * @returns the server's acknowledgement.
 */
export function reprioritiseQueueTurn(
  options: HarnessTargetOptions & { priority: number },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/queue/turns/${encodeURIComponent(options.id,)}/priority`,
    options,
    "POST",
    { priority: options.priority, },
  );
}

/**
 * @param options - token/base resolution, queued turn id and optional reason.
 * @returns the server's acknowledgement.
 */
export function interruptQueueTurn(
  options: HarnessTargetOptions & { reason?: string },
): Promise<HeadlessResult<unknown>> {
  const body = options.reason === undefined ? undefined : { reason: options.reason, };
  return call(
    `/api/v1/harness/queue/turns/${encodeURIComponent(options.id,)}/interrupt`,
    options,
    "POST",
    body,
  );
}

/**
 * @param options - token/base resolution, turn id and optional cancel metadata.
 * @returns the server's cancel outcome.
 */
export function cancelHarnessTurn(
  options: HarnessTargetOptions & {
    chatId?: string;
    reason?: string;
    source?: string;
    detail?: string;
  },
): Promise<HeadlessResult<unknown>> {
  const body: Record<string, unknown> = {};
  for (
    const [key, value,] of [
      ["chatId", options.chatId,],
      ["reason", options.reason,],
      ["source", options.source,],
      ["detail", options.detail,],
    ] as const
  ) {
    if (value !== undefined) { body[key] = value; }
  }

  return call(
    `/api/v1/harness/turns/${encodeURIComponent(options.id,)}/cancel`,
    options,
    "POST",
    body,
  );
}

/**
 * @param options - token/base resolution.
 * @returns discovered harness models merged with capability metadata.
 */
export function harnessModels(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/models", options,);
}

/**
 * @param options - token/base resolution.
 * @returns the harness admin settings view.
 */
export function harnessSettingsGet(
  options: HarnessOptions & { refresh?: boolean } = {},
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/settings${options.refresh ? "?refresh=1" : ""}`,
    options,
  );
}

/**
 * @param options - token/base resolution and the settings patch body.
 * @returns the refreshed harness admin settings view.
 */
export function harnessSettingsSet(
  options: HarnessOptions & { body: Record<string, unknown> },
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/settings", options, "PUT", options.body,);
}

/**
 * @param options - token/base resolution plus optional report filters.
 * @returns this instance's tooling reports.
 */
export function harnessReports(
  options: HarnessOptions & {
    limit?: string;
    offset?: string;
    source?: string;
    category?: string;
    tool?: string;
    dedupeKey?: string;
  } = {},
): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (
    const [key, value,] of [
      ["limit", options.limit,],
      ["offset", options.offset,],
      ["source", options.source,],
      ["category", options.category,],
      ["tool", options.tool,],
      ["dedupe_key", options.dedupeKey,],
    ] as const
  ) {
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return call(`/api/v1/harness/reports${query ? `?${query}` : ""}`, options,);
}

/**
 * @param options - token/base resolution and report body.
 * @returns the stored/deduped report acknowledgement.
 */
export function harnessReportPost(
  options: HarnessOptions & { body: Record<string, unknown> },
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/reports", options, "POST", options.body,);
}

/**
 * @param options - token/base resolution plus latest/run-id/worktree selectors.
 * @returns the persisted bounded check report digest.
 */
export async function harnessCheckReport(
  options: HarnessOptions & { runId?: string; worktreeId?: string; latest?: boolean } = {},
): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  if (options.runId !== undefined && options.runId !== "") {
    params.set("runId", options.runId,);
  }

  if (options.worktreeId !== undefined && options.worktreeId !== "") {
    params.set("worktreeId", options.worktreeId,);
  }

  if (options.latest === true) { params.set("latest", "1",); }
  const query = params.toString();
  const result = await call<unknown>(`/api/v1/agent/check/report${query ? `?${query}` : ""}`, options,);
  if (!result.ok) { return result; }
  const body = result.data;
  if (body !== null && typeof body === "object" && !Array.isArray(body,) && "data" in body) {
    return { ok: true, data: (body as { data: unknown }).data, };
  }

  return result;
}
