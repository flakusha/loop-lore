// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 500

/**
 * Honkbox job-result ingest.
 *
 * Consumes the liveness SSE feed for one job, recovers a dropped `job_result`
 * against the `/v1/jobs` snapshot, streams the artifact to a temp file, checks
 * size/hash/MIME, then persists and links it through the existing createAsset
 * seam. Cancelled, failed and unrecoverable runs never create an asset row.
 *
 * Authorization boundary: this service performs NO permission check. `ownerId` and `links`
 * MUST come from the authenticated session of the calling route (there is no production caller
 * yet, so the boundary is unwritten). The honkbox API key is sent only to the configured
 * `baseUrl` - artifact ids are path-encoded into that URL, never used as server-supplied URLs.
 */

import type { Kysely, } from "kysely";
import fs from "node:fs/promises";
import { createAsset, } from "../../assets/service/create";
import { detectAssetType, extensionForMime, } from "../../assets/service/detect";
import { linkAsset, } from "../../assets/service/links";
import type { AssetLinkInput, AssetRecord, } from "../../assets/service/types";
import { validateFileSize, validateMimeType, } from "../../assets/service/validate";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { jsonParseOr, safeFetch, } from "../../utils";
import {
  type HonkboxArtifactKindRule,
  honkboxArtifactKindRule,
  selectHonkboxArtifactFrames,
} from "./artifact-selection";
import {
  cleanupHonkboxArtifact,
  type DownloadedHonkboxArtifact,
  downloadHonkboxArtifactToTempFile,
  honkboxArtifactByteCap,
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
} from "./artifacts";
import {
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
} from "./capabilities";

/** Jobs snapshot, relative to the `/v1`-inclusive base URL. */
const HONKBOX_JOBS_PATH = "/jobs";

/** One NSFW annotation attached to a honkbox job result (`JobEvent.annotations`). */
export interface HonkboxNsfwAnnotation {
  readonly score: number;
  readonly classes: readonly string[];
  readonly modelVersion: string;
}

/** One parsed honkbox job frame (SSE data or a `/v1/jobs` row). */
export interface HonkboxJobEvent {
  readonly event: string;
  readonly id?: string;
  readonly kind?: string;
  readonly cancelled: boolean;
  readonly step?: number;
  readonly totalSteps?: number;
  readonly pct?: number;
  readonly artifactId?: string;
  readonly sha256?: string;
  readonly sizeBytes?: number;
  readonly status?: string;
  /** Producer artifact name (`artifact_name`); absent on older honkbox. */
  readonly artifactName?: string;
  /** Producer artifact kind (`artifact_kind`): `image`, `model`, `map`, ... */
  readonly artifactKind?: string;
  /** Zero-based emission position (`artifact_index`). */
  readonly artifactIndex?: number;
  /** `true` marks the one preferred artifact of the job (`artifact_primary`). */
  readonly artifactPrimary?: boolean;
  /** NSFW annotations on an artifact-less `job_result` re-emit. */
  readonly annotations?: readonly HonkboxNsfwAnnotation[];
}

/** Options for {@link selectHonkboxArtifact}. */
export interface SelectHonkboxArtifactOptions {
  /** Explicit artifact id requested by the caller; wins over emission order. */
  readonly artifactId?: string;
  /** Producer kind to ingest; defaults to the kind of the primary frame. */
  readonly artifactKind?: string;
}

/** Select one result frame from a job's `job_result` frames.
 *
 * The frame honkbox marked `artifact_primary` wins, then the lowest
 * `artifact_index` (a frame without an index ranks last), then the first
 * result frame (old honkbox carries no selection metadata at all). When the
 * frames carry a producer kind, the selection is the group of frames of that
 * kind and this helper returns its first member.
 *
 * @param frames - result frames in emission order
 * @param opts - optional explicit artifact id and kind
 * @returns the selected frame, or undefined when no result frame is available
 */
export function selectHonkboxArtifact(
  frames: readonly HonkboxJobEvent[],
  opts: SelectHonkboxArtifactOptions = {},
): HonkboxJobEvent | undefined {
  return selectHonkboxArtifactFrames(frames, opts,)[0];
}

/** @param value - unknown JSON value
 * @returns an object view, or undefined
 */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param value - unknown JSON scalar
 * @returns a finite number, or undefined
 */
function asFiniteNumber(value: unknown,): number | undefined {
  return typeof value === "number" && Number.isFinite(value,) ? value : undefined;
}

/** @param value - unknown JSON scalar
 * @returns a non-empty string, or undefined
 */
function asText(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** @param value - unknown JSON value
 * @returns parsed annotations, dropping malformed entries; never throws
 */
function parseHonkboxAnnotations(value: unknown,): HonkboxNsfwAnnotation[] | undefined {
  if (!Array.isArray(value,)) { return undefined; }
  const annotations: HonkboxNsfwAnnotation[] = [];
  for (const entry of value) {
    const row = asRecord(entry,);
    if (!row) { continue; }
    const score = asFiniteNumber(row.score,);
    const modelVersion = asText(row.model_version,) ?? asText(row.modelVersion,);
    if (score === undefined || score < 0 || score > 1 || modelVersion === undefined) { continue; }
    const classes = Array.isArray(row.classes,)
      ? row.classes.flatMap((value,): string[] => {
        const text = asText(value,);
        return text ? [text,] : [];
      },)
      : [];

    annotations.push({ score, classes, modelVersion, },);
  }

  return annotations;
}

/** Artifact selection metadata carried by a job frame.
 * Wrong-typed fields are dropped; the frame stays usable.
 * @param row - decoded JSON object
 * @returns the metadata fields that are present and well-typed
 */
function parseFrameArtifactMeta(row: Record<string, unknown>,): Partial<HonkboxJobEvent> {
  const artifactName = asText(row.artifact_name,) ?? asText(row.artifactName,);
  const artifactKind = asText(row.artifact_kind,) ?? asText(row.artifactKind,);
  const artifactIndex = asFiniteNumber(row.artifact_index,) ?? asFiniteNumber(row.artifactIndex,);
  const artifactPrimary = typeof row.artifact_primary === "boolean"
    ? row.artifact_primary
    : typeof row.artifactPrimary === "boolean"
    ? row.artifactPrimary
    : undefined;

  return {
    ...(artifactName ? { artifactName, } : {}),
    ...(artifactKind ? { artifactKind, } : {}),
    ...(artifactIndex === undefined ? {} : { artifactIndex, }),
    ...(artifactPrimary === undefined ? {} : { artifactPrimary, }),
  };
}

/** Parse one job frame. Missing optional fields stay absent; never throws.
 * @param value - decoded JSON value (SSE `data` payload or a jobs row)
 * @param fallbackEvent - SSE `event:` line when the payload omits `event`
 * @returns the parsed event, or undefined for a non-object payload
 */
export function parseHonkboxJobEvent(
  value: unknown,
  fallbackEvent?: string,
): HonkboxJobEvent | undefined {
  const row = asRecord(value,);
  if (!row) { return undefined; }

  const artifactId = asText(row.artifact_id,) ?? asText(row.artifactId,);
  const sha256 = asText(row.sha256,);
  const sizeBytes = asFiniteNumber(row.size_bytes,) ?? asFiniteNumber(row.sizeBytes,);
  const annotations = parseHonkboxAnnotations(row.annotations,);
  if (
    !artifactId && !sha256 && sizeBytes === undefined &&
    row.event === "job_result" && !annotations?.length
  ) {
    // No artifact and no annotations is not a result — never a success.
    // Annotation-only re-emits are carriers, never asset candidates.
    return undefined;
  }

  return {
    event: asText(row.event,) ?? fallbackEvent ?? "",
    ...(asText(row.id,) ? { id: asText(row.id,), } : {}),
    ...(asText(row.kind,) ? { kind: asText(row.kind,), } : {}),
    cancelled: row.cancelled === true,
    ...(asFiniteNumber(row.step,) === undefined ? {} : { step: asFiniteNumber(row.step,), }),
    ...(asFiniteNumber(row.total_steps,) === undefined
      ? {}
      : { totalSteps: asFiniteNumber(row.total_steps,), }),
    ...(asFiniteNumber(row.pct,) === undefined ? {} : { pct: asFiniteNumber(row.pct,), }),
    ...(artifactId ? { artifactId, } : {}),
    ...(sha256 ? { sha256, } : {}),
    ...(sizeBytes === undefined ? {} : { sizeBytes, }),
    ...parseFrameArtifactMeta(row,),
    ...(asText(row.status,) ? { status: asText(row.status,), } : {}),
    ...(annotations?.length ? { annotations, } : {}),
  };
}

/** One SSE envelope split into its lines, with the stream cursor when present. */
interface SseEnvelope {
  readonly event: string;
  readonly data: string;
  /** Last `id:` line of the frame — the resume cursor the server assigned. */
  readonly id?: string;
}

/** @param frame - raw SSE frame text
 * @returns the event label and concatenated data lines
 */
function parseSseEnvelope(frame: string,): SseEnvelope {
  const lines = frame.split("\n",).map((line,) => line.trimEnd());
  const event = lines.find((line,) => line.startsWith("event:",))?.slice(6,).trim() ?? "";
  const data = lines
    .filter((line,) => line.startsWith("data:",))
    .map((line,) => line.slice(5,).trimStart())
    .join("\n",);

  const ids = lines
    .filter((line,) => line.startsWith("id:",))
    .map((line,) => line.slice(3,).trim());

  const id = ids.length > 0 ? ids[ids.length - 1] : undefined;

  return { event, data, ...(id ? { id, } : {}), };
}

/** Read a live SSE response frame by frame, mirroring the CLI reader.
 * @param response - live event-stream response
 * @yields one envelope per blank-line-delimited frame
 */
async function* readHonkboxFrames(response: Response,): AsyncGenerator<SseEnvelope> {
  if (!response.body) { return; }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let cursor = 0;
  try {
    for (;;) {
      const { done, value, } = await reader.read();
      if (done) { break; }
      buf += decoder.decode(value, { stream: true, },);
      let idx: number;
      while ((idx = buf.indexOf("\n\n", cursor,)) >= 0) {
        const frame = buf.slice(cursor, idx,);
        cursor = idx + 2;
        yield parseSseEnvelope(frame,);
      }

      // Copy the unconsumed tail once per read, not once per frame.
      if (cursor > 0) {
        buf = buf.slice(cursor,);
        cursor = 0;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Options for {@link ingestHonkboxJobResult}. */
export interface IngestHonkboxJobResultOptions {
  /** `/v1`-inclusive honkbox base URL. */
  readonly baseUrl: string;
  /** Bearer credential, never surfaced in results or errors. */
  readonly apiKey?: string;
  /** Setup probe; artifact delivery and local storage must both be present. */
  readonly probe: HonkboxProbeResult | undefined;
  /** Live response returned by `openHonkboxEventStream`. */
  readonly events: Response;
  /** Registry id of the job whose result is being ingested. */
  readonly jobId: string;
  /** Artifact id to select when a job emits several results. */
  readonly artifactId?: string;
  /** Producer kind to ingest; defaults to the kind of the primary frame. */
  readonly artifactKind?: string;
  /** Asset store database. */
  readonly database: Kysely<DB>;
  /** Asset upload directory. */
  readonly uploadDir: string;
  /** Owner of the resulting asset row. */
  readonly ownerId: string;
  /** Entity links applied to the resulting asset (chat and message). */
  readonly links: readonly AssetLinkInput[];
  /** Optional cancellation signal for the download. */
  readonly signal?: AbortSignal;
  /** Optional lower byte ceiling for this ingest, capped by provider limits. */
  readonly maxBytes?: number;
  /** Optional jobs-snapshot override for reconciliation. */
  readonly listJobs?: () => Promise<unknown>;
  /** Optional progress sink for `job_progress` frames. */
  readonly onProgress?: (event: HonkboxJobEvent,) => void;
  /** Optional sink for NSFW annotations on artifact-less result frames. */
  readonly onAnnotations?: (
    annotations: readonly HonkboxNsfwAnnotation[],
    event: HonkboxJobEvent,
  ) => void;
  /** Resume-cursor sink: called with the last SSE `id:` seen, oldest to newest. */
  readonly onEventId?: (id: string,) => void;
}

/** One persisted artifact of a honkbox job result. */
export interface HonkboxIngestedArtifact {
  /** Producer artifact id the job frame carried. */
  readonly artifactId: string;
  /** The stored asset row. */
  readonly asset: AssetRecord;
  /** Content digest of the stored bytes. */
  readonly sha256: string;
  /** Stored byte count. */
  readonly sizeBytes: number;
  /** Producer artifact kind, when the job frame carried one. */
  readonly kind?: string;
}

/** One downloaded artifact waiting to be written to the asset store. */
interface StagedHonkboxArtifact {
  /** The job frame the artifact came from. */
  readonly frame: HonkboxJobEvent;
  /** The staged file, its digest and its content type. */
  readonly downloaded: DownloadedHonkboxArtifact;
  /** Lowercased content type without parameters. */
  readonly mimeType: string;
  /** The storage rule of the producer kind, when the frame carried one. */
  readonly rule: HonkboxArtifactKindRule | undefined;
}

/** Outcome of one ingest attempt. Errors (capability, transport, integrity)
 * throw; ordinary non-success job outcomes return `ok: false` with a reason.
 *
 * `asset`, `artifactId`, `sha256` and `sizeBytes` describe the FIRST persisted
 * artifact (the primary of the selected kind); `artifacts` carries every
 * artifact persisted for the job. */
export type IngestHonkboxJobResultOutcome =
  | {
    ok: true;
    asset: AssetRecord;
    artifactId: string;
    sha256: string;
    sizeBytes: number;
    readonly annotations: readonly HonkboxNsfwAnnotation[];
    /** Every artifact persisted for the job, primary first. */
    readonly artifacts: readonly HonkboxIngestedArtifact[];
  }
  | { ok: false; reason: "cancelled" | "failed" | "no-result"; detail: string };

/** Fail closed before any I/O when the honkbox side lacks the prereqs.
 * @param opts - ingest options
 * @returns {void}
 * @throws {HonkboxArtifactDeliveryUnavailableError}
 */
function assertDeliveryEnabled(opts: IngestHonkboxJobResultOptions,): void {
  if (!isHonkboxFeatureEnabled(opts.probe, "artifactDelivery",)) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox capability artifactDelivery is not available",
    );
  }

  if (!opts.probe?.ok || !opts.probe.supported || !opts.probe.capabilities.storage.dataDirPresent) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox storage.data_dir_present is false",
    );
  }
}

/** @param opts - ingest options
 * @returns the current jobs snapshot
 */
async function jobsSnapshot(opts: IngestHonkboxJobResultOptions,): Promise<unknown> {
  if (opts.listJobs) { return await opts.listJobs(); }
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  const result = await safeFetch<unknown>(`${base}${HONKBOX_JOBS_PATH}`, {
    handle401: false,
    ...(opts.apiKey ? { headers: { Authorization: `Bearer ${opts.apiKey}`, }, } : {}),
  },);

  if (!result.ok) {
    throw new Error(`honkbox jobs reconciliation failed: ${result.error.message}`,);
  }

  return result.data;
}

/** One artifact of a `/v1/jobs` row (`JobInfo.artifacts[]`), as a result frame.
 * @param value - unknown JSON value
 * @returns the artifact frame, or undefined when it carries no artifact id
 */
function parseArtifactRef(value: unknown,): HonkboxJobEvent | undefined {
  const row = asRecord(value,);
  if (!row) { return undefined; }
  const artifactId = asText(row.artifact_id,) ?? asText(row.artifactId,);
  if (!artifactId) { return undefined; }
  const artifactName = asText(row.name,) ?? asText(row.artifact_name,);
  const artifactKind = asText(row.kind,) ?? asText(row.artifact_kind,);
  const artifactIndex = asFiniteNumber(row.index,) ?? asFiniteNumber(row.artifact_index,);
  const artifactPrimary = typeof row.primary === "boolean"
    ? row.primary
    : typeof row.artifact_primary === "boolean"
    ? row.artifact_primary
    : undefined;

  return {
    event: "job_result",
    cancelled: false,
    artifactId,
    ...(artifactName ? { artifactName, } : {}),
    ...(artifactKind ? { artifactKind, } : {}),
    ...(artifactIndex === undefined ? {} : { artifactIndex, }),
    ...(artifactPrimary === undefined ? {} : { artifactPrimary, }),
  };
}

/** Recover the result frames of a dropped job from the current-state snapshot.
 * @param opts - ingest options
 * @returns the recovered result frames, empty when nothing is discoverable
 */
async function reconcileJobArtifacts(
  opts: IngestHonkboxJobResultOptions,
): Promise<HonkboxJobEvent[]> {
  const snapshot = await jobsSnapshot(opts,);
  const doc = asRecord(snapshot,);
  const candidates: unknown = Array.isArray(snapshot,)
    ? snapshot
    : doc && Array.isArray(doc.data,)
    ? doc.data
    : doc && Array.isArray(doc.jobs,)
    ? doc.jobs
    : [];

  const rows = candidates as unknown[];
  const row = rows.find((entry,) => asRecord(entry,)?.id === opts.jobId);
  const record = asRecord(row,);
  if (!record) { return []; }

  // Shipped honkbox lists every artifact of a job in `artifacts[]`.
  if (Array.isArray(record.artifacts,)) {
    const frames = record.artifacts.flatMap((entry,) => {
      const frame = parseArtifactRef(entry,);
      return frame ? [frame,] : [];
    },);

    const selected = selectHonkboxArtifactFrames(frames, {
      artifactId: opts.artifactId,
      artifactKind: opts.artifactKind,
    },);

    if (selected.length > 0) { return selected; }
  }

  // Old honkbox put the one artifact on the job row itself.
  const event = parseHonkboxJobEvent(row, "job_result",);
  return event?.event === "job_result" && event.artifactId ? [event,] : [];
}

/** Consume one honkbox job's SSE frames, download and ingest its artifact.
 * @param opts - connection, probe, stream and asset-store settings
 * @returns the persisted asset, or a structured non-success job outcome
 */
export async function ingestHonkboxJobResult(
  opts: IngestHonkboxJobResultOptions,
): Promise<IngestHonkboxJobResultOutcome> {
  assertDeliveryEnabled(opts,);

  const frames: HonkboxJobEvent[] = [];
  const annotations: HonkboxNsfwAnnotation[] = [];
  let dropped = false;
  for await (const envelope of readHonkboxFrames(opts.events,)) {
    if (envelope.id) { opts.onEventId?.(envelope.id,); }
    if (envelope.event === "events_dropped") {
      dropped = true;
      continue;
    }

    const payload: unknown = envelope.data ? jsonParseOr<unknown>(envelope.data, undefined,) : undefined;

    const event = parseHonkboxJobEvent(payload, envelope.event,);
    if (!event) { continue; }
    if (event.id && event.id !== opts.jobId) { continue; }

    if (event.event === "job_cancelled" || (event.cancelled && event.event === "job_finished")) {
      return { ok: false, reason: "cancelled", detail: `job ${opts.jobId} was cancelled`, };
    }

    if (
      event.event === "job_finished" &&
      (event.status === "failed" || event.status === "error")
    ) {
      return { ok: false, reason: "failed", detail: `job ${opts.jobId} failed`, };
    }

    if (event.event === "job_result" && event.artifactId) { frames.push(event,); }
    if (event.annotations?.length) {
      annotations.push(...event.annotations,);
      opts.onAnnotations?.(event.annotations, event,);
    }

    if (event.event === "job_progress") { opts.onProgress?.(event,); }
    if (event.event === "job_finished") { break; }
  }

  let selected = selectHonkboxArtifactFrames(frames, {
    artifactId: opts.artifactId,
    artifactKind: opts.artifactKind,
  },);

  // A gap frame or a missing result means the snapshot is authoritative — a
  // missed result is never reported as a successful ingest.
  if (dropped || selected.length === 0) {
    const recovered = await reconcileJobArtifacts(opts,);
    if (recovered.length > 0) { selected = recovered; }
  }

  if (selected.length === 0) {
    return {
      ok: false,
      reason: "no-result",
      detail: `no artifact result recovered for job ${opts.jobId}`,
    };
  }

  // Fail closed: an artifact kind the store cannot consume is never written.
  for (const frame of selected) {
    const kind = frame.artifactKind;
    if (kind === undefined) { continue; }
    if (!honkboxArtifactKindRule(kind,)) {
      getChildLogger("integrations/honkbox",)?.warn("honkbox artifact kind is not consumable", {
        jobId: opts.jobId,
        kind,
      },);

      return {
        ok: false,
        reason: "no-result",
        detail: `job ${opts.jobId} produced artifact kind ${kind}, which the asset store cannot consume`,
      };
    }
  }

  const capabilities = opts.probe?.ok && opts.probe.supported ? opts.probe.capabilities : undefined;
  if (!capabilities) {
    throw new HonkboxArtifactDeliveryUnavailableError("honkbox capabilities are unavailable",);
  }

  const capabilityCap = honkboxArtifactByteCap(capabilities,);
  if (
    opts.maxBytes !== undefined &&
    (!Number.isSafeInteger(opts.maxBytes,) || opts.maxBytes <= 0)
  ) {
    throw new HonkboxArtifactValidationError("artifact maxBytes must be a positive safe integer",);
  }

  const maxBytes = Math.min(capabilityCap, opts.maxBytes ?? capabilityCap,);
  const client = {
    baseUrl: opts.baseUrl,
    ...(opts.apiKey ? { apiKey: opts.apiKey, } : {}),
    maxBytes,
  };

  // Download and validate EVERY selected artifact before the first asset row
  // is written: a corrupt later artifact must not leave a half-ingested job.
  const staged: StagedHonkboxArtifact[] = [];
  // Every downloaded temp dir joins the cleanup list the moment it exists: a
  // later artifact that fails validation must not leak the in-flight dir.
  const downloads: DownloadedHonkboxArtifact[] = [];
  const artifacts: HonkboxIngestedArtifact[] = [];
  try {
    for (const frame of selected) {
      const downloaded = await downloadHonkboxArtifactToTempFile(
        client,
        frame.artifactId!,
        opts.signal,
      );

      downloads.push(downloaded,);

      const mimeType = downloaded.contentType.split(";", 1,)[0]!.trim().toLowerCase();

      // A known producer kind fixes the asset type and the MIME family; a
      // legacy frame without a kind falls back to the MIME type.
      const rule = frame.artifactKind ? honkboxArtifactKindRule(frame.artifactKind,) : undefined;
      if (rule && !mimeType.startsWith(rule.mimePrefix,)) {
        throw new HonkboxArtifactValidationError(
          `artifact kind ${frame.artifactKind} does not match content type ${mimeType}`,
        );
      }

      if (frame.sizeBytes !== undefined && frame.sizeBytes !== downloaded.sizeBytes) {
        throw new HonkboxArtifactValidationError(
          `artifact size ${String(downloaded.sizeBytes,)} does not match result ${String(frame.sizeBytes,)}`,
        );
      }

      if (frame.sha256 && frame.sha256.toLowerCase() !== downloaded.sha256) {
        throw new HonkboxArtifactValidationError("artifact sha256 does not match job_result",);
      }

      const mimeError = validateMimeType(mimeType,);
      if (mimeError) { throw new HonkboxArtifactValidationError(mimeError,); }
      const sizeError = validateFileSize(downloaded.sizeBytes, client.maxBytes,);
      if (sizeError) { throw new HonkboxArtifactValidationError(sizeError,); }

      staged.push({ frame, downloaded, mimeType, rule, },);
    }

    for (const item of staged) {
      // ponytail: createAsset still takes a Buffer, so the staged file is read
      // once here; add a streaming store seam when GLBs outgrow the byte cap.
      const bytes = await fs.readFile(item.downloaded.path,);
      if (bytes.byteLength !== item.downloaded.sizeBytes) {
        throw new HonkboxArtifactValidationError("staged artifact size changed while reading",);
      }

      const assetType = item.rule?.assetType ?? detectAssetType(item.mimeType,);
      const ext = extensionForMime(item.mimeType,);
      const { asset, } = await createAsset({
        database: opts.database,
        uploadDir: opts.uploadDir,
        input: {
          ownerId: opts.ownerId,
          filename: `${item.downloaded.sha256}.${ext}`,
          mimeType: item.mimeType,
          assetType,
          sizeBytes: bytes.byteLength,
          buffer: bytes,
          contentHash: item.downloaded.sha256,
          dedupe: false,
          altText: `honkbox artifact ${item.frame.artifactId!}`,
        },
      },);

      for (const link of opts.links) {
        await linkAsset({ database: opts.database, assetId: asset.id, link, },);
      }

      artifacts.push({
        artifactId: item.frame.artifactId!,
        asset,
        sha256: item.downloaded.sha256,
        sizeBytes: bytes.byteLength,
        ...(item.frame.artifactKind ? { kind: item.frame.artifactKind, } : {}),
      },);
    }
  } finally {
    for (const downloaded of downloads) {
      await cleanupHonkboxArtifact(downloaded,);
    }
  }

  const primary = artifacts[0]!;
  return {
    ok: true,
    asset: primary.asset,
    artifactId: primary.artifactId,
    sha256: primary.sha256,
    sizeBytes: primary.sizeBytes,
    annotations,
    artifacts,
  };
}
