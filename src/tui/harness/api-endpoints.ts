// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 275

/**
 * Harness TUI route functions: one GET loader or POST/PUT action per admin
 * endpoint, thin over the ./api-fetch primitives.
 */
import { API_BASE, } from "../chat";
import { buildResult, doFetch, doFetchText, type HarnessFetchResult, postAction, } from "./api-fetch";
import type {
  EscalationsView,
  GradingRunsView,
  LedgerView,
  ModelsView,
  PendingPermissionsResponse,
  ProjectInstanceRevokeView,
  ProjectInstancesView,
  ProjectsView,
  QueueView,
  ReportsView,
  SandboxFileReadView,
  SandboxFilesView,
  SettingsView,
} from "./api-types";
import type { HarnessProfileUsage, HarnessRunDetail, HarnessRunSummary, HarnessStats, } from "./types";

/** Server-side run filters the runs route accepts. */
export interface HarnessRunFilters {
  model?: string;
  profile?: string;
  taskType?: string;
  result?: string;
  turnId?: string;
}

/**
 * Load recent harness runs.
 * @param limit - max number of runs to return
 * @param sessionToken - admin session token
 * @param filters - optional server-side run filters
 * @returns the fetch result carrying up to `limit` run summaries
 */
export async function loadRuns(
  limit: number,
  sessionToken: string | undefined,
  filters: HarnessRunFilters = {},
): Promise<HarnessFetchResult<{ items: HarnessRunSummary[] }>> {
  const query = new URLSearchParams({ limit: String(limit,), },);
  for (const [key, value,] of Object.entries(filters,)) {
    if (value !== undefined && value !== "") { query.set(key, value,); }
  }

  return doFetch(`${API_BASE}/api/v1/harness/runs?${query.toString()}`, sessionToken,);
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
 * Read the raw harness usage ledger rows (insertion order).
 * Read-only: the TUI never posts to the ledger route.
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the ledger rows
 */
export async function loadLedger(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<LedgerView>> {
  return doFetch(`${API_BASE}/api/v1/harness/ledger`, sessionToken,);
}

/**
 * Load scoped project summaries (worktrees/rollup/remotes embedded).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the project list
 */
export async function loadProjects(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<ProjectsView>> {
  return doFetch(`${API_BASE}/api/v1/projects`, sessionToken,);
}

/**
 * Load the instances enrolled on one project (caps, heartbeat, stale flag).
 * @param projectId - the project whose enrolments to list
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the instance list
 */
export async function loadProjectInstances(
  projectId: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<ProjectInstancesView>> {
  return doFetch(`${API_BASE}/api/v1/projects/${encodeURIComponent(projectId,)}/instances`, sessionToken,);
}

/**
 * Revoke one enrolment from a project (DELETE …/enrol?instanceId=…,
 * mirroring the web panel); a 404 means the row is already gone.
 * @param projectId - project holding the enrolment
 * @param instanceId - enrolled instance to revoke
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the revoke acknowledgement
 */
export async function revokeProjectInstance(
  projectId: string,
  instanceId: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<ProjectInstanceRevokeView>> {
  const raw = await postAction<ProjectInstanceRevokeView>(
    `${API_BASE}/api/v1/projects/${encodeURIComponent(projectId,)}/enrol?instanceId=${encodeURIComponent(instanceId,)}`,
    sessionToken,
    undefined,
    "DELETE",
  );

  return buildResult(raw,);
}

/** Server-side report filters/pagination the reports route accepts. */
export interface HarnessReportFilters {
  limit?: number;
  offset?: number;
  source?: string;
  category?: string;
  tool?: string;
  dedupeKey?: string;
}

/**
 * Load tooling failure reports (read-only, newest first on the server).
 * @param sessionToken - admin session token
 * @param filters - optional server-side filters and page window
 * @returns the fetch result carrying the report page and its total
 */
export async function loadReports(
  sessionToken: string | undefined,
  filters: HarnessReportFilters = {},
): Promise<HarnessFetchResult<ReportsView>> {
  const query = new URLSearchParams();
  if (filters.limit !== undefined) { query.set("limit", String(filters.limit,),); }
  if (filters.offset !== undefined && filters.offset > 0) { query.set("offset", String(filters.offset,),); }
  if (filters.source !== undefined) { query.set("source", filters.source,); }
  if (filters.category !== undefined) { query.set("category", filters.category,); }
  if (filters.tool !== undefined) { query.set("tool", filters.tool,); }
  if (filters.dedupeKey !== undefined) { query.set("dedupe_key", filters.dedupeKey,); }
  const qs = query.toString();
  return doFetch(`${API_BASE}/api/v1/harness/reports${qs === "" ? "" : `?${qs}`}`, sessionToken,);
}

/**
 * Load bounded shadow-grading run summaries (read-only).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the grading-run rows
 */
export async function loadGradingRuns(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<GradingRunsView>> {
  return doFetch(`${API_BASE}/api/v1/admin/grading/runs?limit=50`, sessionToken,);
}

/**
 * Read the admin harness Prometheus metrics body (plain text).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the exposition text
 */
export async function loadMetricsText(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<string>> {
  return doFetchText(`${API_BASE}/api/v1/harness/metrics`, sessionToken,);
}

/**
 * Read the effective harness admin settings, with per-profile availability.
 * Read-only: the TUI never calls the settings PUT route.
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the settings view
 */
export async function loadSettings(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SettingsView>> {
  return doFetch(`${API_BASE}/api/v1/harness/settings`, sessionToken,);
}

/**
 * List one level of a run's sandbox tree. Read-only: no write route.
 * @param sessionToken - admin session token
 * @param runId - run whose sandbox is listed
 * @param relPath - repo-relative subdirectory, empty for the root
 * @returns the fetch result carrying the sandbox listing
 */
export async function loadSandboxFiles(
  sessionToken: string | undefined,
  runId: string,
  relPath: string,
): Promise<HarnessFetchResult<SandboxFilesView>> {
  const url = `${API_BASE}/api/v1/harness/runs/${encodeURIComponent(runId,)}/files?path=${
    encodeURIComponent(relPath,)
  }`;

  return doFetch(url, sessionToken,);
}

/**
 * Read one sandbox file's capped content. Read-only companion of
 * {@link loadSandboxFiles}: same guard, same error mapping.
 * @param sessionToken - admin session token
 * @param runId - run whose sandbox holds the file
 * @param relPath - file path, relative to the sandbox root
 * @returns the fetch result carrying `{ path, text, truncated }`
 */
export async function loadSandboxFileContent(
  sessionToken: string | undefined,
  runId: string,
  relPath: string,
): Promise<HarnessFetchResult<SandboxFileReadView>> {
  const url = `${API_BASE}/api/v1/harness/runs/${encodeURIComponent(runId,)}/file?path=${encodeURIComponent(relPath,)}`;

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
 * Load the harness turn queue (newest first, with live occupancy).
 * @param limitOrToken - max rows, or the session token (legacy one-arg form)
 * @param sessionToken - admin session token
 * @param filters - optional server-side status/batch/limit filters
 * @returns the fetch result carrying the listed turns
 */
export interface HarnessQueueFilters {
  batchId?: string;
  status?: string;
  limit?: number;
}

export async function loadQueue(
  limitOrToken?: number | string,
  sessionToken?: string,
  filters: HarnessQueueFilters = {},
): Promise<HarnessFetchResult<QueueView>> {
  const limit = typeof limitOrToken === "number" ? limitOrToken : filters.limit;
  const token = typeof limitOrToken === "string" ? limitOrToken : sessionToken;
  const query = new URLSearchParams();
  if (limit !== undefined) { query.set("limit", String(limit,),); }
  if (filters.batchId !== undefined && filters.batchId !== "") { query.set("batchId", filters.batchId,); }
  if (filters.status !== undefined && filters.status !== "") { query.set("status", filters.status,); }
  const qs = query.toString();
  return doFetch(`${API_BASE}/api/v1/harness/queue${qs === "" ? "" : `?${qs}`}`, token,);
}

/**
 * Load the pending repo-access escalation requests (oldest first).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the pending requests
 */
export async function loadEscalations(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<EscalationsView>> {
  return doFetch(`${API_BASE}/api/v1/harness/escalations`, sessionToken,);
}

/**
 * Load the read-only harness model discovery list (profiles in preference order).
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the discovered models
 */
export async function loadModels(
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<ModelsView>> {
  return doFetch(`${API_BASE}/api/v1/harness/models`, sessionToken,);
}

/**
 * List one level of a run's sandbox tree (dev-compatible alias of loadSandboxFiles).
 * @param runId - the run whose sandbox is listed
 * @param relPath - repo-relative directory inside the sandbox, "" for the root
 * @param sessionToken - admin session token
 * @returns the fetch result carrying the directory entries
 */
export async function loadRunFiles(
  runId: string,
  relPath: string,
  sessionToken: string | undefined,
): Promise<HarnessFetchResult<SandboxFilesView>> {
  return loadSandboxFiles(sessionToken, runId, relPath,);
}
