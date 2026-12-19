// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 555
// Cohesive single-endpoint client (/v1 downloads): wire DTOs, request builders,
// defensive parsers and create/cancel/verify share one upstream contract.

/**
 * Honkbox managed-download client (cycle slice 3).
 *
 * Wire shapes re-expressed from the honkbox HTTP API field lists
 * (`POST /v1/downloads`, `DELETE /v1/downloads/{id}`,
 * `POST /v1/downloads/verify`); no honkbox code is copied. Progress stays
 * the poll contract on the existing GET reads — there is no SSE surface.
 *
 * Gating is dynamic: a create is refused (typed `unavailable`, no transport
 * call) unless the probed capabilities advertise the resolved provider as
 * `implemented` (top-level `downloads` rows) or name it in
 * `model_lifecycle.downloads.providers`. The provider roster grows
 * server-side (hf/direct/polyhaven/github_release/model_scope/zenodo …),
 * so nothing here hardcodes which providers exist — only the two reserved
 * names are special: they are never in the implemented set, so they are
 * refused before any call. Credentials ride the `token_env` NAME only;
 * raw token values are never accepted or forwarded by this client.
 */

import { safeJsonStringify, } from "../../utils";
import {
  type HonkboxCapabilities,
  type HonkboxDownloadsCapability,
  type HonkboxModelLifecycle,
  honkboxPathSegment,
  normalizeHonkboxBaseUrl,
} from "./capabilities";
import type { HonkboxRemoteCatalogDownloadRef, } from "./catalog-search";
import { HONKBOX_DOWNLOADS_PATH, } from "./model-lifecycle";

/** Verify endpoint relative to the `/v1`-inclusive base URL. */
export const HONKBOX_DOWNLOAD_VERIFY_PATH = "/downloads/verify";

/** Download deadline when the caller does not narrow it. */
export const DEFAULT_HONKBOX_DOWNLOAD_TIMEOUT_MS = 3_000;

/** Download modality targets the managed-download routes accept. */
export const HONKBOX_DOWNLOAD_KINDS = [
  "llm",
  "sd",
  "stt",
  "tts",
  "ocr",
  "upscaler",
  "asset",
] as const;

/** One accepted download modality (`DownloadRequest.kind`). */
export type HonkboxDownloadKind = (typeof HONKBOX_DOWNLOAD_KINDS)[number];

/** Conventional honkbox env-file names for the hf / direct-civitai /
 * github_release / model_scope / zenodo download providers. The VALUES live in
 * honkbox's env file or process env (loop-lore pointer:
 * `generation.autoStart.honkbox.envFile`); `tokenEnv` carries only the NAME. */
export const HONKBOX_DOWNLOAD_TOKEN_ENVS = [
  "HF_TOKEN",
  "CIVITAI_TOKEN",
  "GITHUB_TOKEN",
  "MODELSCOPE_TOKEN",
  "ZENODO_TOKEN",
] as const;

/** Caller-facing create input. `tokenEnv` is an env-var NAME resolved
 * inside honkbox's fetch, never a credential value. */
export interface HonkboxDownloadCreateInput {
  /** HF-style repo id (`owner/name`); pairs with `file` or `path`. */
  readonly repo?: string;
  /** Repo-relative file path inside `repo` (legacy spelling). */
  readonly file?: string;
  /** Direct URL; the alternative source form (for `polyhaven`, the asset id). */
  readonly url?: string;
  /** Target modality under the managed models root. */
  readonly kind: HonkboxDownloadKind;
  /** Provider selection; omitted infers hf (repo) or direct (url). */
  readonly provider?: string;
  /** Pinned revision (hf: exactly 40 lowercase hex; github_release: tag). */
  readonly revision?: string;
  /** New-style single-file spelling; supplying both `file` and `path` fails. */
  readonly path?: string;
  /** HF tree-plan glob selections. */
  readonly allowPatterns?: readonly string[];
  /** HF tree-plan glob exclusions. */
  readonly ignorePatterns?: readonly string[];
  /** Confined subdirectory under the managed kind root. */
  readonly destinationRoot?: string;
  /** NAME of the env var holding the source credential (`[A-Z_][A-Z0-9_]*`). */
  readonly tokenEnv?: string;
  /** Expected sha256 of the fetched bytes (64 lowercase hex). */
  readonly expectedSha256?: string;
  /** Plan only: resolve the plan without touching disk (HTTP 200 plan). */
  readonly dryRun?: boolean;
  /** Resume policy: reuse matching staging instead of cold-restarting. */
  readonly resume?: boolean;
}

/** Wire body for `POST /v1/downloads` (absent optionals are omitted). */
export interface HonkboxDownloadRequestBody {
  readonly repo?: string;
  readonly file?: string;
  readonly url?: string;
  readonly kind: HonkboxDownloadKind;
  readonly provider?: string;
  readonly revision?: string;
  readonly path?: string;
  readonly allow_patterns?: readonly string[];
  readonly ignore_patterns?: readonly string[];
  readonly destination_root?: string;
  readonly token_env?: string;
  readonly expected_sha256?: string;
  readonly dry_run?: boolean;
  readonly resume?: boolean;
}

/** 202 acceptance body (`POST /v1/downloads`). */
export interface HonkboxDownloadAccepted {
  readonly id: string;
  readonly state: string;
}

/** One file inside a dry-run plan. */
export interface HonkboxDownloadDryRunFile {
  readonly path: string;
  readonly bytesTotal?: number;
  readonly expectedSha256?: string;
}

/** Dry-run plan body (HTTP 200 when `dry_run: true`). */
export interface HonkboxDownloadDryRunPlan {
  readonly provider: string;
  readonly revision?: string;
  readonly files: readonly HonkboxDownloadDryRunFile[];
  readonly notes: readonly string[];
}

/** Verify input (`POST /v1/downloads/verify`). */
export interface HonkboxDownloadVerifyInput {
  readonly kind: HonkboxDownloadKind;
  readonly path: string;
}

/** Verify verdict (`POST /v1/downloads/verify`). */
export interface HonkboxDownloadVerifyResult {
  readonly kind: string;
  readonly path: string;
  readonly state: string;
  readonly sha256: string;
  readonly expectedSha256?: string;
  readonly bytes: number;
}

/** Operations this client can perform. */
export type HonkboxDownloadOperation = "createDownload" | "cancelDownload" | "verifyDownload";

/** Shared failure shape for download calls. */
export interface HonkboxDownloadFailure {
  readonly ok: false;
  readonly operation: HonkboxDownloadOperation;
  readonly reason:
    | "unavailable"
    | "invalid-base-url"
    | "unreachable"
    | "http-error"
    | "malformed-response";
  readonly detail: string;
  readonly httpStatus?: number;
}

/** Create outcome: 202 accepted, or the 200 dry-run plan when requested. */
export type HonkboxDownloadCreateResult =
  | { ok: true; operation: "createDownload"; dryRun: false; data: HonkboxDownloadAccepted }
  | { ok: true; operation: "createDownload"; dryRun: true; data: HonkboxDownloadDryRunPlan }
  | HonkboxDownloadFailure;

/** Cancel outcome: 204 translated to a typed acknowledgement. */
export type HonkboxDownloadCancelResult =
  | { ok: true; operation: "cancelDownload"; data: { readonly id: string; readonly cancelled: true } }
  | HonkboxDownloadFailure;

/** Verify outcome. */
export type HonkboxDownloadVerifyCallResult =
  | { ok: true; operation: "verifyDownload"; data: HonkboxDownloadVerifyResult }
  | HonkboxDownloadFailure;

/** Options for {@link createHonkboxDownloadClient}. */
export interface HonkboxDownloadClientOptions {
  /** Provider base URL including `/v1` (trailing slashes tolerated). */
  readonly baseUrl: string;
  /** Bearer credential (admin scope for downloads; never browser-exposed). */
  readonly apiKey?: string;
  /** Probed capabilities gating providers and lifecycle flags. */
  readonly capabilities?: Pick<HonkboxCapabilities, "downloads" | "modelLifecycle">;
  /** Transport seam for tests; defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
  /** Deadline in ms (default {@link DEFAULT_HONKBOX_DOWNLOAD_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
}

/** The managed-download client surface. */
export interface HonkboxDownloadClient {
  /** `POST /v1/downloads` — refused before transport unless the resolved
   * provider is advertised as implemented. */
  readonly createDownload: (input: HonkboxDownloadCreateInput,) => Promise<HonkboxDownloadCreateResult>;
  /** `DELETE /v1/downloads/{id}` — gated on the advertised cancel flag. */
  readonly cancelDownload: (id: string,) => Promise<HonkboxDownloadCancelResult>;
  /** `POST /v1/downloads/verify` — re-hash one managed file. */
  readonly verifyDownload: (input: HonkboxDownloadVerifyInput,) => Promise<HonkboxDownloadVerifyCallResult>;
}

/** Validate a create input and build the wire body. Pure; never throws.
 * @param input - caller-facing download coordinates
 * @returns the wire body, or a named validation error */
export function buildHonkboxDownloadRequest(
  input: HonkboxDownloadCreateInput,
): { ok: true; body: HonkboxDownloadRequestBody } | { ok: false; error: string } {
  if (!(HONKBOX_DOWNLOAD_KINDS as readonly string[]).includes(input.kind,)) {
    return { ok: false, error: `unknown download kind ${String(input.kind,)}`, };
  }

  const repo = nonBlank(input.repo,);
  const file = nonBlank(input.file,);
  const path = nonBlank(input.path,);
  const url = nonBlank(input.url,);
  const provider = nonBlank(input.provider,);
  const revision = nonBlank(input.revision,);
  const tokenEnv = nonBlank(input.tokenEnv,);
  const expectedSha256 = nonBlank(input.expectedSha256,);

  if (file && path) {
    return { ok: false, error: "file and path are ambiguous; supply exactly one", };
  }

  if (url && (repo || file || path)) {
    return { ok: false, error: "exactly one source form: repo+file/path or url", };
  }

  if (!url && !repo) {
    return { ok: false, error: "repo+file or url is required", };
  }

  if (repo && !file && !path) {
    return { ok: false, error: "repo requires a file or path", };
  }

  if (file && !repo) {
    return { ok: false, error: "file requires a repo", };
  }

  const resolvedProvider = provider ?? (repo ? "hf" : "direct");
  if (resolvedProvider === "hf" && revision && !/^[0-9a-f]{40}$/.test(revision,)) {
    return { ok: false, error: "hf revision must be exactly 40 lowercase hex characters", };
  }

  if (resolvedProvider === "zenodo" && revision) {
    return { ok: false, error: "zenodo records take no revision; repo is the version pin", };
  }

  if (expectedSha256 && !/^[0-9a-f]{64}$/.test(expectedSha256,)) {
    return { ok: false, error: "expected_sha256 must be 64 lowercase hex characters", };
  }

  if (tokenEnv && !/^[A-Z_][A-Z0-9_]*$/.test(tokenEnv,)) {
    return { ok: false, error: "token_env must be an env var NAME ([A-Z_][A-Z0-9_]*)", };
  }

  const allowPatterns = cleanPatterns(input.allowPatterns,);
  const ignorePatterns = cleanPatterns(input.ignorePatterns,);
  const destinationRoot = nonBlank(input.destinationRoot,);
  return {
    ok: true,
    body: {
      ...(repo ? { repo, } : {}),
      ...(file ? { file, } : {}),
      ...(url ? { url, } : {}),
      kind: input.kind,
      ...(provider ? { provider, } : {}),
      ...(revision ? { revision, } : {}),
      ...(path ? { path, } : {}),
      ...(allowPatterns.length > 0 ? { allow_patterns: allowPatterns, } : {}),
      ...(ignorePatterns.length > 0 ? { ignore_patterns: ignorePatterns, } : {}),
      ...(destinationRoot ? { destination_root: destinationRoot, } : {}),
      ...(tokenEnv ? { token_env: tokenEnv, } : {}),
      ...(expectedSha256 ? { expected_sha256: expectedSha256, } : {}),
      ...(input.dryRun !== undefined ? { dry_run: input.dryRun, } : {}),
      ...(input.resume !== undefined ? { resume: input.resume, } : {}),
    },
  };
}

/** Build a create input from a catalog `download_ref` (the search→download
 * handoff). The revision rides along only when it is a full 40-hex commit
 * SHA; mutable ref names are dropped, never invented into a SHA. The
 * file's published sha256 should be passed as `expectedSha256` by the
 * caller when it wants the digest enforced from the catalog fact. */
export function buildHonkboxDownloadRequestFromRef(
  ref: HonkboxRemoteCatalogDownloadRef,
  opts: {
    readonly kind: HonkboxDownloadKind;
    readonly expectedSha256?: string;
    readonly dryRun?: boolean;
    readonly resume?: boolean;
    readonly tokenEnv?: string;
  },
): { ok: true; body: HonkboxDownloadRequestBody } | { ok: false; error: string } {
  const revision = ref.revision && /^[0-9a-f]{40}$/.test(ref.revision,)
    ? ref.revision
    : undefined;

  return buildHonkboxDownloadRequest({
    repo: ref.repo,
    file: ref.file,
    kind: opts.kind,
    provider: ref.source,
    ...(revision ? { revision, } : {}),
    ...(opts.expectedSha256 ? { expectedSha256: opts.expectedSha256, } : {}),
    ...(opts.dryRun !== undefined ? { dryRun: opts.dryRun, } : {}),
    ...(opts.resume !== undefined ? { resume: opts.resume, } : {}),
    ...(opts.tokenEnv ? { tokenEnv: opts.tokenEnv, } : {}),
  },);
}

/** Parse a 202 acceptance body; requires id+state. */
export function parseHonkboxDownloadAccepted(
  data: unknown,
): { ok: true; data: HonkboxDownloadAccepted } | { ok: false; error: string } {
  const doc = asRecord(data,);
  const id = asString(doc?.id,);
  const state = asString(doc?.state,);
  return id && state
    ? { ok: true, data: { id, state, }, }
    : { ok: false, error: "download acceptance has no id/state", };
}

/** Parse a dry-run plan body; requires provider + files array. */
export function parseHonkboxDownloadDryRunPlan(
  data: unknown,
): { ok: true; data: HonkboxDownloadDryRunPlan } | { ok: false; error: string } {
  const doc = asRecord(data,);
  const provider = asString(doc?.provider,);
  if (!doc || !provider || !Array.isArray(doc.files,)) {
    return { ok: false, error: "dry-run plan has no provider/files", };
  }

  const revision = asString(doc.revision,);
  return {
    ok: true,
    data: {
      provider,
      ...(revision ? { revision, } : {}),
      files: asRecordArray(doc.files,).flatMap((row,) => {
        const path = asString(row.path,);
        if (!path) { return []; }
        const expectedSha256 = asString(row.expected_sha256,);
        return [{
          path,
          ...(typeof row.bytes_total === "number" && Number.isFinite(row.bytes_total,)
            ? { bytesTotal: row.bytes_total, }
            : {}),
          ...(expectedSha256 ? { expectedSha256, } : {}),
        },];
      },),
      notes: asStringArray(doc.notes,),
    },
  };
}

/** Parse a verify verdict body; requires kind/path/state/sha256/bytes. */
export function parseHonkboxDownloadVerifyResult(
  data: unknown,
): { ok: true; data: HonkboxDownloadVerifyResult } | { ok: false; error: string } {
  const doc = asRecord(data,);
  const kind = asString(doc?.kind,);
  const path = asString(doc?.path,);
  const state = asString(doc?.state,);
  const sha256 = asString(doc?.sha256,);
  if (
    !doc || !kind || !path || !state || !sha256 ||
    typeof doc.bytes !== "number" || !Number.isFinite(doc.bytes,)
  ) {
    return { ok: false, error: "verify result is missing kind/path/state/sha256/bytes", };
  }

  const expectedSha256 = asString(doc.expected_sha256,);
  return {
    ok: true,
    data: {
      kind,
      path,
      state,
      sha256,
      ...(expectedSha256 ? { expectedSha256, } : {}),
      bytes: doc.bytes,
    },
  };
}

/**
 * Create the managed-download client bound to one probed capability
 * snapshot. Every method never throws — validation, gating, transport,
 * HTTP and parse failures map onto the Result unions above, and gating
 * failures never reach transport.
 * @param opts - endpoint, credential, probed capabilities and transport seam
 * @returns the download client
 */
export function createHonkboxDownloadClient(
  opts: HonkboxDownloadClientOptions,
): HonkboxDownloadClient {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  const lifecycle: HonkboxModelLifecycle | undefined = opts.capabilities?.modelLifecycle;
  const topLevel: HonkboxDownloadsCapability | undefined = opts.capabilities?.downloads;
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_HONKBOX_DOWNLOAD_TIMEOUT_MS;

  /** Provider gate for one resolved provider; undefined means advertised. */
  function providerGate(provider: string, resume: boolean | undefined,): string | undefined {
    if (topLevel && topLevel.providers.length > 0) {
      const row = topLevel.providers.find((candidate,) => candidate.provider === provider);
      if (!row) {
        return `honkbox download provider ${provider} not advertised`;
      }

      if (!row.implemented) {
        return `honkbox download provider ${provider} is reserved/not implemented`;
      }

      if (resume === true && row.resume === false) {
        return `honkbox download provider ${provider} does not advertise resume`;
      }

      return undefined;
    }

    const lifecycleProviders = lifecycle?.downloads.providers ?? [];
    if (lifecycleProviders.length > 0) {
      return lifecycleProviders.includes(provider,)
        ? undefined
        : `honkbox download provider ${provider} not advertised`;
    }

    return "honkbox downloads not advertised by this server";
  }

  /** Gate for cancel/verify: any advertised download surface opens them,
   * except cancel additionally needs the lifecycle cancel flag when a
   * lifecycle descriptor is present. */
  function surfaceGate(operation: HonkboxDownloadOperation,): string | undefined {
    const anyImplemented = (topLevel?.providers ?? []).some((row,) => row.implemented);
    const lifecycleProviders = lifecycle?.downloads.providers ?? [];
    if (!anyImplemented && lifecycleProviders.length === 0) {
      return "honkbox downloads not advertised by this server";
    }

    if (operation === "cancelDownload" && lifecycle && !lifecycle.downloads.cancel) {
      return "honkbox download cancel not advertised";
    }

    return undefined;
  }

  /** Issue one gated request; transport/HTTP failures map onto Results. */
  async function call(
    operation: HonkboxDownloadOperation,
    init: RequestInit,
    path: string,
  ): Promise<{ ok: true; response: Response } | HonkboxDownloadFailure> {
    if (!base) {
      return {
        ok: false,
        operation,
        reason: "invalid-base-url",
        detail: "baseUrl must not be blank",
      };
    }

    try {
      const response = await fetchFn(`${base}${path}`, {
        ...init,
        headers: {
          accept: "application/json",
          ...(init.body ? { "content-type": "application/json", } : {}),
          ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs,),
      },);

      if (!response.ok) {
        return {
          ok: false,
          operation,
          reason: "http-error",
          detail: `honkbox answered HTTP ${String(response.status,)}`,
          httpStatus: response.status,
        };
      }

      return { ok: true, response, };
    } catch (error) {
      return {
        ok: false,
        operation,
        reason: "unreachable",
        detail: error instanceof Error ? error.message : String(error,),
      };
    }
  }

  /** Parse a JSON response body, or map the failure onto a Result. */
  async function parseBody<T,>(
    operation: HonkboxDownloadOperation,
    response: Response,
    parse: (data: unknown,) => { ok: true; data: T } | { ok: false; error: string },
  ): Promise<{ ok: true; data: T } | HonkboxDownloadFailure> {
    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      return {
        ok: false,
        operation,
        reason: "malformed-response",
        detail: error instanceof Error ? error.message : String(error,),
      };
    }

    const parsed = parse(data,);
    return parsed.ok
      ? { ok: true, data: parsed.data, }
      : { ok: false, operation, reason: "malformed-response", detail: parsed.error, };
  }

  function unavailable<T extends HonkboxDownloadOperation,>(
    operation: T,
    detail: string,
  ): HonkboxDownloadFailure {
    return { ok: false, operation, reason: "unavailable", detail, };
  }

  return {
    createDownload: async (input,) => {
      const built = buildHonkboxDownloadRequest(input,);
      if (!built.ok) { return unavailable("createDownload", built.error,); }
      const resolvedProvider = nonBlank(input.provider,) ??
        (nonBlank(input.repo,) ? "hf" : "direct");

      const gate = providerGate(resolvedProvider, input.resume,);
      if (gate) { return unavailable("createDownload", gate,); }
      if (input.dryRun === true && lifecycle && !lifecycle.downloads.dryRun) {
        return unavailable("createDownload", "honkbox download dry_run not advertised",);
      }

      if (input.resume === true && lifecycle && !lifecycle.downloads.resume) {
        return unavailable("createDownload", "honkbox download resume not advertised",);
      }

      const serialized = safeJsonStringify(built.body,);
      if (!serialized.ok) {
        return unavailable("createDownload", "download request is not serializable",);
      }

      const result = await call(
        "createDownload",
        { method: "POST", body: serialized.value, },
        HONKBOX_DOWNLOADS_PATH,
      );

      if (!result.ok) { return result; }
      const response = result.response;
      if (input.dryRun === true) {
        const parsed = await parseBody("createDownload", response, parseHonkboxDownloadDryRunPlan,);
        return parsed.ok
          ? { ok: true, operation: "createDownload", dryRun: true, data: parsed.data, }
          : parsed;
      }

      const parsed = await parseBody("createDownload", response, parseHonkboxDownloadAccepted,);
      return parsed.ok
        ? { ok: true, operation: "createDownload", dryRun: false, data: parsed.data, }
        : parsed;
    },
    cancelDownload: async (id,) => {
      const trimmed = id.trim();
      const segment = honkboxPathSegment(trimmed,);
      if (!segment) {
        return unavailable("cancelDownload", "download id must be one non-dot path segment",);
      }

      const gate = surfaceGate("cancelDownload",);
      if (gate) { return unavailable("cancelDownload", gate,); }
      const result = await call(
        "cancelDownload",
        { method: "DELETE", },
        `${HONKBOX_DOWNLOADS_PATH}/${segment}`,
      );

      if (!result.ok) { return result; }
      return {
        ok: true,
        operation: "cancelDownload",
        data: { id: trimmed, cancelled: true, },
      };
    },
    verifyDownload: async (input,) => {
      if (!(HONKBOX_DOWNLOAD_KINDS as readonly string[]).includes(input.kind,)) {
        return unavailable("verifyDownload", `unknown download kind ${String(input.kind,)}`,);
      }

      const path = input.path.trim();
      if (
        !path || path.startsWith("/",) || path.includes("\\",) ||
        path.split("/",).includes("..",)
      ) {
        return unavailable("verifyDownload", "verify path must be a confined relative path",);
      }

      const gate = surfaceGate("verifyDownload",);
      if (gate) { return unavailable("verifyDownload", gate,); }
      const serialized = safeJsonStringify({ kind: input.kind, path, },);
      if (!serialized.ok) {
        return unavailable("verifyDownload", "verify request is not serializable",);
      }

      const result = await call(
        "verifyDownload",
        { method: "POST", body: serialized.value, },
        HONKBOX_DOWNLOAD_VERIFY_PATH,
      );

      if (!result.ok) { return result; }
      const response = result.response;
      const parsed = await parseBody("verifyDownload", response, parseHonkboxDownloadVerifyResult,);
      return parsed.ok
        ? { ok: true, operation: "verifyDownload", data: parsed.data, }
        : parsed;
    },
  };
}

/** @param value - unknown JSON value
 * @returns the trimmed string, or undefined when absent/non-string/blank */
function nonBlank(value: string | undefined,): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** @param values - optional glob list
 * @returns trimmed non-empty entries */
function cleanPatterns(values: readonly string[] | undefined,): string[] {
  if (!values) { return []; }
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed) { out.push(trimmed,); }
  }

  return out;
}

/** @param value - unknown JSON value
 * @returns the string, or undefined when absent/non-string/empty */
function asString(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** @param value - unknown JSON value
 * @returns an object view, or undefined for non-objects/arrays */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param value - unknown JSON value
 * @returns an array of non-empty strings
 */
function asStringArray(value: unknown,): string[] {
  if (!Array.isArray(value,)) { return []; }
  const out: string[] = [];
  for (const entry of value) {
    const text = asString(entry,);
    if (text) { out.push(text,); }
  }

  return out;
}

/** @param value - unknown JSON value
 * @returns an array of object views
 */
function asRecordArray(value: unknown,): Record<string, unknown>[] {
  if (!Array.isArray(value,)) { return []; }
  const out: Record<string, unknown>[] = [];
  for (const entry of value) {
    const obj = asRecord(entry,);
    if (obj) { out.push(obj,); }
  }

  return out;
}
