// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Typed honkbox video client: submit / poll / result.
 *
 * Honkbox has no dedicated video route and `features.video` is hard-false,
 * but generic ComfyUI workflow jobs (`POST /v1/jobs/comfyui`) run MP4
 * templates today. This client submits template slots there and polls the
 * shared jobs registry (`GET /v1/jobs`), selecting the video artifact with
 * the existing ingest helpers. Gating is on the `jobs` capability (the
 * workflow-job registry), NOT `features.video`; ComfyUI availability and
 * template loadability surface as named fail-closed errors, never a bare
 * 404 passthrough. Base URL, bearer auth and artifact selection reuse the
 * existing honkbox integration helpers.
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

/** ComfyUI workflow jobs, relative to the `/v1`-inclusive base URL. */
export const HONKBOX_VIDEO_JOBS_PATH = "/jobs/comfyui";

/** Jobs snapshot polled for status/results, relative to the base URL. */
const HONKBOX_JOBS_PATH = "/jobs";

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

/** One typed template slot value (`{kind, value}` per the comfyui jobs wire). */
export interface HonkboxVideoSlot {
  readonly kind: string;
  readonly value: unknown;
}

/** One video workflow submission (`POST /v1/jobs/comfyui`). */
export interface HonkboxVideoSubmitRequest {
  /** Template id (e.g. `ltx25-t2v`); loadable templates ship with honkbox. */
  readonly templateId: string;
  /** Template version pin. */
  readonly templateVersion: string;
  /** Optional graph sha256 pin; honkbox answers 409 on digest mismatch. */
  readonly templateSha256?: string;
  /** Template slots by name; kinds are honkbox-declared (`text`, `u64`, …). */
  readonly slots?: Readonly<Record<string, HonkboxVideoSlot>>;
  /** Convenience text slot: sent as the `prompt` slot unless `slots` overrides it. */
  readonly prompt?: string;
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
  /** Setup probe that drives the shared jobs gate. */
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
 * Fail closed before any I/O when workflow jobs are absent. The gate is the
 * `jobs` capability (ComfyUI workflow jobs ride the jobs registry);
 * `features.video` stays hard-false upstream and is deliberately NOT the
 * gate. ComfyUI/template availability is honkbox-side and surfaces as named
 * submit errors.
 * @param probe - cached or fresh capabilities probe
 * @returns {void}
 * @throws {HonkboxVideoUnavailableError} when workflow jobs are not advertised
 */
export function assertHonkboxVideoAvailable(
  probe: HonkboxProbeResult | undefined,
): void {
  if (!isHonkboxFeatureEnabled(probe, "jobs",)) {
    throw new HonkboxVideoUnavailableError(
      "honkbox video is unavailable: the jobs capability (comfyui workflow jobs) is absent or false",
    );
  }
}

/** @param value - unknown JSON value
 * @returns an object view, or undefined for non-objects/arrays */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param snapshot - parsed `/v1/jobs` payload
 * @param jobId - registry id to find
 * @returns the job row, or undefined when the snapshot carries no such job */
function findJobRow(snapshot: unknown, jobId: string,): Record<string, unknown> | undefined {
  const doc = asRecord(snapshot,);
  const rows: unknown = Array.isArray(snapshot,)
    ? snapshot
    : doc && Array.isArray(doc.data,)
    ? doc.data
    : doc && Array.isArray(doc.jobs,)
    ? doc.jobs
    : [];

  return (rows as unknown[]).find((entry,) => asRecord(entry,)?.id === jobId) as Record<string, unknown> | undefined;
}

/**
 * Build a video client over `POST /v1/jobs/comfyui` + the jobs snapshot,
 * gated on the jobs capability. No HTTP is attempted when the probe is
 * missing, unsupported or lacks `jobs`.
 * @param opts - endpoint, credential, probe and deadline
 * @returns the submit/poll/result client
 * @throws {HonkboxVideoUnavailableError} when workflow jobs are unavailable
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

  const jobRow = async (jobId: string,): Promise<Record<string, unknown> | undefined> =>
    findJobRow(await call<unknown>(HONKBOX_JOBS_PATH,), jobId,);

  return {
    async submit(request,) {
      if (!request.templateId?.trim() || !request.templateVersion?.trim()) {
        throw new HonkboxVideoUnavailableError(
          "honkbox video submit requires a template id and version",
        );
      }

      const slots: Record<string, HonkboxVideoSlot> = {
        ...(request.prompt !== undefined ? { prompt: { kind: "text", value: request.prompt, }, } : {}),
        ...request.slots,
      };

      const result = await safeFetch<{ job_id?: unknown }>(`${base}${HONKBOX_VIDEO_JOBS_PATH}`, {
        method: "POST",
        body: {
          template_id: request.templateId,
          template_version: request.templateVersion,
          ...(request.templateSha256 ? { template_sha256: request.templateSha256, } : {}),
          slots,
        },
        ...(headers ? { headers, } : {}),
        handle401: false,
        ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs, }),
      },);

      if (!result.ok) {
        // Named fail-closed reasons, never a bare upstream 404: an unknown
        // template and a down ComfyUI are operator-actionable distinctions.
        if (result.status === 404) {
          throw new HonkboxVideoUnavailableError(
            `honkbox video template ${request.templateId}:${request.templateVersion} is not loadable (unknown template)`,
          );
        }

        if (result.status === 501) {
          throw new HonkboxVideoUnavailableError("honkbox comfyui is unavailable for video workflow jobs",);
        }

        if (result.status === 409) {
          throw new HonkboxVideoUnavailableError("honkbox video template digest mismatch",);
        }

        throw new HonkboxVideoUnavailableError(
          `honkbox video submit failed: ${result.error.message}`,
        );
      }

      const jobId = typeof result.data.job_id === "string" && result.data.job_id.length > 0
        ? result.data.job_id
        : undefined;

      if (!jobId) {
        throw new HonkboxVideoUnavailableError("honkbox video submit answered no job id",);
      }

      return { jobId, };
    },

    async poll(jobId,) {
      const row = await jobRow(jobId,);
      const pct = typeof row?.pct === "number" ? row.pct : undefined;
      const status = typeof row?.status === "string" && row.status.length > 0
        ? row.status
        : "unknown";

      return {
        jobId,
        status,
        ...(pct === undefined ? {} : { pct, }),
      };
    },

    async result(jobId,) {
      const row = await jobRow(jobId,);
      if (!row) {
        throw new HonkboxVideoUnavailableError(`honkbox video job ${jobId} is not in the jobs snapshot`,);
      }

      const frames = (Array.isArray(row.artifacts,) ? row.artifacts : [row,])
        .map((entry,) => parseHonkboxJobEvent(entry, "job_result",))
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
