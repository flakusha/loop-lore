// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
/** Verified manifest ingest for honkbox's typed OpenSCAD jobs. */

import { safeFetch, } from "../../utils";
import {
  honkboxArtifactByteCap,
  type HonkboxArtifactClientOptions,
} from "./artifacts";
import { normalizeHonkboxBaseUrl, } from "./capabilities";
import type {
  OpenScadJobAccepted,
  OpenScadJobCompletion,
  OpenScadJobRequest,
} from "./openscad";
import {
  ingestHonkboxJobResult,
  type IngestHonkboxJobResultOptions,
  type IngestHonkboxJobResultOutcome,
} from "./result-ingest";

/** Manifest documents are tiny; never buffer an unbounded provider response. */
const MANIFEST_MAX_BYTES = 64 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const CONTENT_URLS_PATH = "/content-urls";
const MANIFEST_NAME = "manifest.json";
const RECIPE_VERSION = "openscad-prop-v1";
const SHA256_RE = /^[0-9a-f]{64}$/;

type OpenScadManifestClientOptions = Pick<
  HonkboxArtifactClientOptions,
  "baseUrl" | "apiKey" | "timeoutMs"
>;

/** A missing, unsafe, malformed, or mismatched OpenSCAD completion manifest. */
export class HonkboxOpenScadManifestError extends Error {
  /** */
  constructor(message: string, options?: ErrorOptions,) {
    super(message, options,);
    this.name = "HonkboxOpenScadManifestError";
  }
}

/** Generic asset-ingest outcome paired with its verified completion record. */
export type IngestHonkboxOpenScadJobResultOutcome =
  | {
    ok: false;
    outcome: Extract<IngestHonkboxJobResultOutcome, { ok: false }>;
  }
  | {
    ok: true;
    outcome: Extract<IngestHonkboxJobResultOutcome, { ok: true }>;
    completion: OpenScadJobCompletion;
  };

/** @param value - unknown JSON value
 * @returns a non-array object, or undefined
 */
function record(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param value - candidate object
 * @param keys - the complete allowed key set
 * @returns whether the object has exactly those keys
 */
function exactKeys(value: Record<string, unknown>, keys: readonly string[],): boolean {
  return Object.keys(value,).length === keys.length && keys.every((key,) => Object.hasOwn(value, key,));
}

/** @param value - unknown JSON scalar
 * @returns a finite positive number, or undefined
 */
function positiveNumber(value: unknown,): number | undefined {
  return typeof value === "number" && Number.isFinite(value,) && value > 0 ? value : undefined;
}

/** @param value - unknown JSON scalar
 * @returns a non-empty string, or undefined
 */
function text(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** @param value - unknown JSON scalar
 * @returns a non-negative safe integer, or undefined
 */
function count(value: unknown,): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value,) && value >= 0 ? value : undefined;
}

/** Parse the closed prop union without retaining unknown wire fields.
 * @param value - decoded JSON value
 * @returns a canonical prop
 * @throws {HonkboxOpenScadManifestError} when the shape is not exact
 */
function parseProp(value: unknown,): OpenScadJobCompletion["job"]["prop"] {
  const row = record(value,);
  if (!row) { throw new HonkboxOpenScadManifestError("manifest job.prop is not an object",); }

  if (row.kind === "box") {
    if (!exactKeys(row, ["kind", "width_mm", "depth_mm", "height_mm",],)) {
      throw new HonkboxOpenScadManifestError("manifest box prop has unexpected fields",);
    }

    const width = positiveNumber(row.width_mm,);
    const depth = positiveNumber(row.depth_mm,);
    const height = positiveNumber(row.height_mm,);
    if (width === undefined || depth === undefined || height === undefined) {
      throw new HonkboxOpenScadManifestError("manifest box dimensions must be positive finite numbers",);
    }

    return { kind: "box", width_mm: width, depth_mm: depth, height_mm: height, };
  }

  if (row.kind === "cylinder") {
    if (!exactKeys(row, ["kind", "diameter_mm", "height_mm", "segments",],)) {
      throw new HonkboxOpenScadManifestError("manifest cylinder prop has unexpected fields",);
    }

    const diameter = positiveNumber(row.diameter_mm,);
    const height = positiveNumber(row.height_mm,);
    const segments = count(row.segments,);
    if (diameter === undefined || height === undefined || segments === undefined || segments < 3) {
      throw new HonkboxOpenScadManifestError("manifest cylinder dimensions or segments are invalid",);
    }

    return { kind: "cylinder", diameter_mm: diameter, height_mm: height, segments, };
  }

  throw new HonkboxOpenScadManifestError("manifest job.prop.kind is unsupported",);
}

/** @param value - unknown JSON value
 * @returns three finite numbers, or undefined
 */
function vector(value: unknown,): [number, number, number,] | undefined {
  if (!Array.isArray(value,) || value.length !== 3) { return undefined; }
  if (value.some((entry,) => typeof entry !== "number" || !Number.isFinite(entry,))) { return undefined; }
  return value as [number, number, number,];
}

/** Parse the exact producer DTO, including nested deny-unknown-fields shapes.
 * @param value - decoded JSON value
 * @returns a canonical completion record
 * @throws {HonkboxOpenScadManifestError} when any field is malformed
 */
function parseCompletion(value: unknown,): OpenScadJobCompletion {
  const row = record(value,);
  const keys = [
    "manifest",
    "openscad_version",
    "recipe_version",
    "recipe_sha256",
    "job",
    "artifacts",
    "warnings",
    "stats",
  ];

  if (!row || !exactKeys(row, keys,)) {
    throw new HonkboxOpenScadManifestError("manifest completion has unexpected fields",);
  }

  if (count(row.manifest,) !== 1) {
    throw new HonkboxOpenScadManifestError("manifest schema version must be 1",);
  }

  const version = text(row.openscad_version,);
  const recipeVersion = text(row.recipe_version,);
  const recipeHash = text(row.recipe_sha256,);
  if (!version || !recipeVersion || !recipeHash || !SHA256_RE.test(recipeHash,)) {
    throw new HonkboxOpenScadManifestError("manifest engine, recipe, or recipe hash is invalid",);
  }

  const job = record(row.job,);
  if (!job || !exactKeys(job, ["prop",],)) {
    throw new HonkboxOpenScadManifestError("manifest job has unexpected fields",);
  }

  const prop = parseProp(job.prop,);

  if (!Array.isArray(row.artifacts,)) {
    throw new HonkboxOpenScadManifestError("manifest artifacts must be an array",);
  }

  const artifacts = row.artifacts.map((entry,) => {
    const artifact = record(entry,);
    if (!artifact || !exactKeys(artifact, ["name", "kind", "bytes", "sha256", "artifact_id",],)) {
      throw new HonkboxOpenScadManifestError("manifest artifact has unexpected fields",);
    }

    const name = text(artifact.name,);
    const kind = text(artifact.kind,);
    const bytes = count(artifact.bytes,);
    const sha256 = text(artifact.sha256,);
    const artifactId = text(artifact.artifact_id,);
    if (!name || !kind || bytes === undefined || bytes === 0 || !sha256 || !SHA256_RE.test(sha256,) || !artifactId) {
      throw new HonkboxOpenScadManifestError("manifest artifact fields are invalid",);
    }

    return { name, kind, bytes, sha256, artifact_id: artifactId, };
  },);

  if (!Array.isArray(row.warnings,) || row.warnings.some((warning,) => typeof warning !== "string")) {
    throw new HonkboxOpenScadManifestError("manifest warnings must be strings",);
  }

  const stats = record(row.stats,);
  if (!stats || !exactKeys(stats, ["triangles", "min_mm", "max_mm",],)) {
    throw new HonkboxOpenScadManifestError("manifest stats have unexpected fields",);
  }

  const triangles = count(stats.triangles,);
  const min = vector(stats.min_mm,);
  const max = vector(stats.max_mm,);
  if (triangles === undefined || triangles === 0) {
    throw new HonkboxOpenScadManifestError("manifest triangle count must be positive",);
  }

  if (!min || !max) {
    throw new HonkboxOpenScadManifestError("manifest geometry bounds are invalid",);
  }

  if (min.some((coordinate, index,) => coordinate > max[index]!)) {
    throw new HonkboxOpenScadManifestError("manifest geometry bounds are inverted",);
  }

  return {
    manifest: 1,
    openscad_version: version,
    recipe_version: recipeVersion,
    recipe_sha256: recipeHash,
    job: { prop, },
    artifacts,
    warnings: [...row.warnings,] as string[],
    stats: { triangles, min_mm: min, max_mm: max, },
  };
}

/** @param left - canonical prop
 * @param right - requested prop
 * @returns whether every typed parameter matches
 */
function sameProp(
  left: OpenScadJobCompletion["job"]["prop"],
  right: OpenScadJobRequest["prop"],
): boolean {
  if (left.kind !== right.kind) { return false; }
  if (left.kind === "box" && right.kind === "box") {
    return left.width_mm === right.width_mm &&
      left.depth_mm === right.depth_mm &&
      left.height_mm === right.height_mm;
  }

  if (left.kind === "cylinder" && right.kind === "cylinder") {
    return left.diameter_mm === right.diameter_mm &&
      left.height_mm === right.height_mm &&
      left.segments === right.segments;
  }

  return false;
}

/** Validate that the completion describes the submitted typed request.
 * @param completion - strictly parsed manifest
 * @param request - original typed request
 * @returns {void}
 * @throws {HonkboxOpenScadManifestError} on any request echo mismatch
 */
function assertRequestEcho(completion: OpenScadJobCompletion, request: OpenScadJobRequest,): void {
  if (request.manifest !== 1 || completion.manifest !== request.manifest) {
    throw new HonkboxOpenScadManifestError("manifest schema does not match the requested schema",);
  }

  if (completion.recipe_version !== RECIPE_VERSION) {
    throw new HonkboxOpenScadManifestError("manifest recipe version is unsupported",);
  }

  if (completion.openscad_version !== request.engine.openscad_version) {
    throw new HonkboxOpenScadManifestError("manifest OpenSCAD version does not match the request",);
  }

  if (!sameProp(completion.job.prop, request.prop,)) {
    throw new HonkboxOpenScadManifestError("manifest prop does not match the request",);
  }
}

/** Resolve the provider's signed relative URL without permitting redirects,
 * credentials, fragments, alternate content, or unsigned bearer fallback.
 * @param client - honkbox connection settings
 * @param accepted - accepted OpenSCAD job
 * @param minted - content-url response
 * @returns the validated absolute URL and expiry
 * @throws {HonkboxOpenScadManifestError} when the minted URL is unsafe or invalid
 */
function validateContentUrl(
  client: OpenScadManifestClientOptions,
  bundle: string,
  minted: Record<string, unknown>,
): { url: URL; expiresUnix: number } {
  if (!exactKeys(minted, ["url", "expires_unix",],)) {
    throw new HonkboxOpenScadManifestError("content-url response has unexpected fields",);
  }

  const raw = text(minted.url,);
  const expiresUnix = count(minted.expires_unix,);
  if (!raw || expiresUnix === undefined || expiresUnix <= Date.now() / 1000) {
    throw new HonkboxOpenScadManifestError("content URL is missing or expired",);
  }

  if (!raw.startsWith("/",) || raw.startsWith("//",)) {
    throw new HonkboxOpenScadManifestError("content URL must be relative",);
  }

  const base = new URL(normalizeHonkboxBaseUrl(client.baseUrl,),);
  const url = new URL(raw, base,);
  const expectedPath = `${base.pathname.replace(/\/$/, "",)}/jobs/${
    encodeURIComponent(bundle,)
  }/content/${MANIFEST_NAME}`;

  if (
    url.origin !== base.origin || url.pathname !== expectedPath || url.hash ||
    url.username || url.password
  ) {
    throw new HonkboxOpenScadManifestError("content URL is not the same-origin job manifest",);
  }

  const params = [...url.searchParams.entries(),];
  if (
    params.length !== 3 ||
    new Set(params.map(([key,],) => key),).size !== 3 ||
    !params.every(([key,],) => key === "expires" || key === "sig" || key === "scope")
  ) {
    throw new HonkboxOpenScadManifestError("content URL has invalid signed query fields",);
  }

  const queryExpiry = url.searchParams.get("expires",);
  const signature = url.searchParams.get("sig",);
  if (
    queryExpiry !== String(expiresUnix,) || url.searchParams.get("scope",) !== "read" ||
    !signature || !SHA256_RE.test(signature,)
  ) {
    throw new HonkboxOpenScadManifestError("content URL signature or expiry is invalid",);
  }

  return { url, expiresUnix, };
}

/** Mint and fetch one job manifest, then validate its exact typed DTO.
 * @param client - honkbox connection settings
 * @param accepted - accepted OpenSCAD job
 * @param request - original typed request, used to verify the completion echo
 * @returns the verified completion record
 * @throws {HonkboxOpenScadManifestError} when any step fails closed
 */
export async function fetchHonkboxOpenScadManifest(
  client: OpenScadManifestClientOptions,
  accepted: OpenScadJobAccepted,
  request: OpenScadJobRequest,
): Promise<OpenScadJobCompletion> {
  try {
    if (!accepted.bundle) {
      throw new HonkboxOpenScadManifestError("OpenSCAD acceptance did not include a bundle id",);
    }

    const base = normalizeHonkboxBaseUrl(client.baseUrl,);
    if (!base) { throw new HonkboxOpenScadManifestError("honkbox baseUrl is blank",); }
    const timeout = client.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const auth: Record<string, string> = client.apiKey
      ? { Authorization: `Bearer ${client.apiKey}`, }
      : {};

    const minted = await safeFetch<unknown>(`${base}${CONTENT_URLS_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth, },
      body: { job_id: accepted.bundle, content_name: MANIFEST_NAME, },
      maxSize: MANIFEST_MAX_BYTES,
      timeout,
      redirect: "error",
      handle401: false,
      includeErrorBody: true,
    },);

    if (!minted.ok) {
      throw new HonkboxOpenScadManifestError(
        `honkbox content-url request failed${minted.status ? ` (HTTP ${String(minted.status,)})` : ""}`,
      );
    }

    const mintedRecord = record(minted.data,);
    if (!mintedRecord) {
      throw new HonkboxOpenScadManifestError("content-url response is not an object",);
    }

    const { url, } = validateContentUrl(client, accepted.bundle, mintedRecord,);
    const fetched = await safeFetch<unknown>(url.toString(), {
      maxSize: MANIFEST_MAX_BYTES,
      timeout,
      redirect: "error",
      handle401: false,
    },);

    if (!fetched.ok) {
      throw new HonkboxOpenScadManifestError(
        `honkbox manifest fetch failed${fetched.status ? ` (HTTP ${String(fetched.status,)})` : ""}`,
      );
    }

    const completion = parseCompletion(fetched.data,);
    assertRequestEcho(completion, request,);
    return completion;
  } catch (error) {
    if (error instanceof HonkboxOpenScadManifestError) { throw error; }
    throw new HonkboxOpenScadManifestError("honkbox OpenSCAD manifest is unavailable", { cause: error, },);
  }
}

/** Ingest the STL through the existing asset path once, then require its
 * completion manifest to describe exactly that persisted artifact.
 * @param opts - generic job-result ingest settings
 * @param accepted - accepted OpenSCAD job
 * @param request - original typed request
 * @returns the generic outcome plus a verified completion on success
 */
export async function ingestHonkboxOpenScadJobResult(
  opts: IngestHonkboxJobResultOptions,
  accepted: OpenScadJobAccepted,
  request: OpenScadJobRequest,
): Promise<IngestHonkboxOpenScadJobResultOutcome> {
  const capabilities = opts.probe?.ok && opts.probe.supported ? opts.probe.capabilities : undefined;
  if (!capabilities) {
    throw new HonkboxOpenScadManifestError("honkbox capabilities are unavailable",);
  }

  const advertisedCap = honkboxArtifactByteCap(capabilities,);
  const requestedCap = Number.isSafeInteger(request.output.max_bytes,) && request.output.max_bytes > 0
    ? request.output.max_bytes
    : advertisedCap;

  const maxBytes = Math.min(advertisedCap, requestedCap, opts.maxBytes ?? Number.MAX_SAFE_INTEGER,);

  const outcome = await ingestHonkboxJobResult({ ...opts, maxBytes, },);
  if (!outcome.ok) { return { ok: false, outcome, }; }

  const completion = await fetchHonkboxOpenScadManifest(
    {
      baseUrl: opts.baseUrl,
      ...(opts.apiKey ? { apiKey: opts.apiKey, } : {}),
    },
    accepted,
    request,
  );

  if (completion.artifacts.length !== 1) {
    throw new HonkboxOpenScadManifestError("manifest must contain exactly one STL artifact",);
  }

  const artifact = completion.artifacts[0]!;
  if (artifact.bytes > request.output.max_bytes) {
    throw new HonkboxOpenScadManifestError("manifest artifact exceeds the requested output byte cap",);
  }

  if (artifact.name !== "output.stl" || artifact.kind !== "stl") {
    throw new HonkboxOpenScadManifestError("manifest output is not the single output.stl artifact",);
  }

  if (
    artifact.artifact_id !== outcome.artifactId ||
    artifact.bytes !== outcome.sizeBytes ||
    artifact.sha256 !== outcome.sha256.toLowerCase()
  ) {
    throw new HonkboxOpenScadManifestError("manifest artifact does not match the ingested asset",);
  }

  if (outcome.asset.mime_type !== "model/stl" || outcome.asset.asset_type !== "model") {
    throw new HonkboxOpenScadManifestError("ingested asset is not the manifest STL model",);
  }

  return { ok: true, outcome, completion, };
}
