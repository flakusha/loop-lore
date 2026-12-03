// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Typed honkbox video client: submit / poll / result.
 *
 * The landed honkbox contract advertises `features.video = false` and no
 * `/v1/videos` path. Every entry point fails closed behind the shared
 * capability gate, so an opt-in never silently renders elsewhere or fakes a
 * result. Base URL, bearer auth and artifact selection reuse the existing
 * honkbox integration helpers.
 */

import { safeFetch, } from "../../utils";
import {
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
} from "./capabilities";
import { honkboxChatBaseUrl, } from "./provider-config";
import {
  parseHonkboxJobEvent,
  selectHonkboxArtifact,
} from "./result-ingest";

/** Video jobs, relative to the `/v1`-inclusive base URL. */
export const HONKBOX_VIDEO_JOBS_PATH = "/videos/jobs";

/** Raised when an opt-in selects a honkbox video route that is not available. */
export class HonkboxVideoUnavailableError extends Error {
  /** HTTP status for route error mapping. */
  readonly status = 503;
  /** @param message - fail-closed reason, never a credential */
  constructor(message: string,) {
    super(message,);
    this.name = "HonkboxVideoUnavailableError";
  }
}

/** One render submission. */
export interface HonkboxVideoSubmitRequest {
  readonly workflowId: string;
  readonly prompt: string;
}

/** One submitted video job. */
export interface HonkboxVideoJob {
  readonly jobId: string;
  readonly status: string;
  readonly pct?: number;
}

/** The selected result artifact of a video job. */
export interface HonkboxVideoResult {
  readonly artifactId: string;
  readonly sha256?: string;
  readonly sizeBytes?: number;
}

/** Endpoint and gate inputs for {@link createHonkboxVideoClient}. */
export interface HonkboxVideoClientOptions {
  /** Provider base URL, with or without a trailing `/v1`. */
  readonly baseUrl: string;
  /** Bearer credential; never surfaced in errors. */
  readonly apiKey?: string;
  /** Setup probe that drives the shared video feature gate. */
  readonly probe: HonkboxProbeResult | undefined;
  /** Per-request deadline in ms. */
  readonly timeoutMs?: number;
}

/** Submit/poll/result seam for one honkbox video backend. */
export interface HonkboxVideoClient {
  submit(request: HonkboxVideoSubmitRequest,): Promise<{ jobId: string }>;
  poll(jobId: string,): Promise<HonkboxVideoJob>;
  result(jobId: string,): Promise<HonkboxVideoResult>;
}

/**
 * Fail closed before any I/O when the video route is absent. Honkbox ties
 * `features.video = false` to no `/v1/videos` path, so the shared feature gate
 * is the route check; a server that flips the flag must mount the route too.
 * @param probe - cached or fresh capabilities probe
 * @returns {void}
 * @throws {HonkboxVideoUnavailableError} when video is not advertised
 */
export function assertHonkboxVideoAvailable(
  probe: HonkboxProbeResult | undefined,
): void {
  if (!isHonkboxFeatureEnabled(probe, "video",)) {
    throw new HonkboxVideoUnavailableError(
      "honkbox video is unavailable: features.video is absent or false",
    );
  }
}

/**
 * Build a video client, gated on the shared capability check. No HTTP is
 * attempted when the probe is missing, unsupported or lacks `features.video`.
 * @param opts - endpoint, credential, probe and deadline
 * @returns the submit/poll/result client
 * @throws {HonkboxVideoUnavailableError} when the video route is unavailable
 */
export function createHonkboxVideoClient(
  opts: HonkboxVideoClientOptions,
): HonkboxVideoClient {
  assertHonkboxVideoAvailable(opts.probe,);
  const base = honkboxChatBaseUrl(opts.baseUrl,);
  const headers = opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : undefined;

  const call = async <T,>(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<T> => {
    const result = await safeFetch<T>(`${base}${path}`, {
      ...(headers ? { headers, } : {}),
      handle401: false,
      ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs, }),
      ...(init?.method ? { method: init.method, } : {}),
      ...(init?.body !== undefined ? { body: init.body, } : {}),
    },);

    if (!result.ok) {
      throw new HonkboxVideoUnavailableError(
        `honkbox video request failed: ${result.error.message}`,
      );
    }

    return result.data;
  };

  return {
    async submit(request,) {
      const payload = await call<{ job_id?: unknown }>(HONKBOX_VIDEO_JOBS_PATH, {
        method: "POST",
        body: { workflow_id: request.workflowId, prompt: request.prompt, },
      },);

      const jobId = typeof payload.job_id === "string" && payload.job_id.length > 0
        ? payload.job_id
        : undefined;

      if (!jobId) {
        throw new HonkboxVideoUnavailableError("honkbox video submit answered no job id",);
      }

      return { jobId, };
    },

    async poll(jobId,) {
      const payload = await call<Record<string, unknown>>(
        `${HONKBOX_VIDEO_JOBS_PATH}/${encodeURIComponent(jobId,)}`,
      );

      const pct = typeof payload.pct === "number" ? payload.pct : undefined;
      const status = typeof payload.status === "string" && payload.status.length > 0
        ? payload.status
        : "unknown";

      return {
        jobId,
        status,
        ...(pct === undefined ? {} : { pct, }),
      };
    },

    async result(jobId,) {
      const payload = await call<unknown>(
        `${HONKBOX_VIDEO_JOBS_PATH}/${encodeURIComponent(jobId,)}/result`,
      );

      const frames = (Array.isArray(payload,) ? payload : [payload,])
        .map((frame,) => parseHonkboxJobEvent(frame, "job_result",))
        .filter((frame,): frame is NonNullable<typeof frame> => frame !== undefined)
        .filter((frame,) => frame.event === "job_result");

      const selected = selectHonkboxArtifact(frames,);
      if (!selected?.artifactId) {
        throw new HonkboxVideoUnavailableError("honkbox video result answered no artifact",);
      }

      return {
        artifactId: selected.artifactId,
        ...(selected.sha256 ? { sha256: selected.sha256, } : {}),
        ...(selected.sizeBytes === undefined ? {} : { sizeBytes: selected.sizeBytes, }),
      };
    },
  };
}
