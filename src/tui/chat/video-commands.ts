// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI commands for the async video job control plane: poll a job's status,
 * cancel a pending one, retry a terminal one. No backend changes.
 *
 * Bare `/video status` polls the most recently referenced job; the id is
 * remembered here after every successful status read, and `/video status <id>`
 * re-points the memory at an explicit job. Cancel and retry always take an
 * explicit id - a destructive action behind a bare command would be a typo
 * away from hitting the wrong job.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { toDate, } from "../../utils/date";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const VIDEO_COMMANDS: CommandDescriptor[] = [
  { name: "video", descriptionKey: "commands.video", },
];

/** Persisted clip reference of a done job, as GET video/status reports it. */
export interface VideoJobAsset {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
  provider: string;
}

/** Narrowed `data` of GET /api/v1/generation/video/status/:jobId. */
export interface VideoJobStatus {
  jobId: string;
  status: string;
  deferred?: boolean;
  scheduledFor?: number | null;
  error?: string;
  asset?: VideoJobAsset;
}

/** Result of one video job API call. */
export type VideoResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) - mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Last jobId a status command observed; bare `/video status` re-polls it. */
let lastJobId: string | undefined;

/** Forget the remembered job id (tests only). */
export function resetLastJobId(): void {
  lastJobId = undefined;
}

/** One authenticated JSON call; every job route answers `{ data }`. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  method: "GET" | "POST",
): Promise<VideoResult<T>> {
  try {
    const result = await _fetch<{ data: T }>(`${API_BASE}${path}`, {
      method,
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },);

    if (!result.ok) {
      return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
    }

    return { ok: true, data: result.data.data, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** @returns one video job's status; 404 for foreign jobs. */
export function getVideoJobStatus(
  jobId: string,
  sessionToken: string | undefined,
): Promise<VideoResult<VideoJobStatus>> {
  return call(`/api/v1/generation/video/status/${encodeURIComponent(jobId,)}`, sessionToken, "GET",);
}

/**
 * Cancel an owned pending job through POST /api/v1/generation/jobs/:id/cancel.
 * Idempotent on the server: an already-terminal job answers with its status.
 */
export function cancelVideoJob(
  jobId: string,
  sessionToken: string | undefined,
): Promise<VideoResult<{ jobId: string; status: string }>> {
  return call(`/api/v1/generation/jobs/${encodeURIComponent(jobId,)}/cancel`, sessionToken, "POST",);
}

/**
 * Retry an owned terminal (or resume a deferred) job through
 * POST /api/v1/generation/jobs/:id/retry. The server answers 202 with the
 * fresh job id; a repeated retry returns the original retry's id.
 */
export function retryVideoJob(
  jobId: string,
  sessionToken: string | undefined,
): Promise<VideoResult<{ jobId: string; status: string; resumed?: boolean; retriedFrom?: string }>> {
  return call(`/api/v1/generation/jobs/${encodeURIComponent(jobId,)}/retry`, sessionToken, "POST",);
}

/** Render one status payload as the lines shown in the transcript. */
function statusLines(status: VideoJobStatus,): string[] {
  const lines = [`Video job ${status.jobId}: ${status.status}`,];
  if (status.deferred) {
    lines.push(`  deferred${status.scheduledFor ? ` until ${toDate(status.scheduledFor,).toISOString()}` : ""}`,);
  }

  if (status.error) {
    lines.push(`  error: ${status.error}`,);
  }

  if (status.asset) {
    lines.push(`  asset: ${status.asset.id} (${status.asset.filename}, ${status.asset.mimeType})`,);
    lines.push(`  url: ${status.asset.url}`,);
  }

  return lines;
}

/**
 * Dispatch `/video status|cancel|retry`.
 * @param host - chat widget host (token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchVideoCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [name, sub, ...args] = text.split(/\s+/,);
  if (name !== "/video") { return false; }

  if (sub !== "status" && sub !== "cancel" && sub !== "retry") {
    host.showError("Usage: /video status [jobId] | /video cancel <jobId> | /video retry <jobId>",);
    return true;
  }

  if (sub !== "status" && args.length === 0) {
    host.showError(
      sub === "cancel"
        ? "Usage: /video cancel <jobId> - cancels the named pending job."
        : "Usage: /video retry <jobId> - resubmits the named terminal job.",
    );

    return true;
  }

  const jobId = args[0] ?? lastJobId;
  if (!jobId) {
    host.showError("No video job referenced yet - run /video status <jobId> first.",);
    return true;
  }

  if (sub === "cancel") {
    const result = await cancelVideoJob(jobId, host.sessionToken,);
    if (!result.ok) {
      host.showError(result.error,);
      return true;
    }

    host.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: `Video job ${result.data.jobId}: ${result.data.status}`,
    },);

    return true;
  }

  if (sub === "retry") {
    const result = await retryVideoJob(jobId, host.sessionToken,);
    if (!result.ok) {
      host.showError(result.error,);
      return true;
    }

    lastJobId = result.data.jobId;
    host.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: `Video job ${result.data.jobId}: ${result.data.status}${
        result.data.resumed === true
          ? " (resumed)"
          : result.data.retriedFrom
          ? ` (retry of ${result.data.retriedFrom})`
          : ""
      }`,
    },);

    return true;
  }

  const result = await getVideoJobStatus(jobId, host.sessionToken,);
  if (!result.ok) {
    host.showError(result.error,);
    return true;
  }

  lastJobId = result.data.jobId;
  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: statusLines(result.data,).join("\n",),
  },);

  return true;
}
