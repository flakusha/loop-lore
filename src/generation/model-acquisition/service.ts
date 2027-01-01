// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 690
// Cohesive acquisition service: destination resolution, HF planning, one job
// registry and the honkbox-preference bridge share one request contract.

/**
 * Model acquisition service for ComfyUI model folders.
 *
 * Plans and runs a download from a model source (`huggingface` by default, or
 * `modelscope` / `huggingbay`) into a folder resolved from the ComfyUI model-folder registry,
 * with an optional SHA-256 and size caps enforced by {@link downloadSourceFiles}.
 * When honkbox is configured and its catalog hosts the repo (HuggingFace or
 * ModelScope), the managed honkbox download is preferred and this service only
 * tracks the upstream job.
 *
 * The models root comes from `LOOP_LORE_COMFYUI_MODELS_DIR` (the ComfyUI
 * install's `models/` directory); nothing here hardcodes a folder name. Each
 * source's credential comes from its own env var (`HF_TOKEN`,
 * `MODELSCOPE_TOKEN`) and is never echoed.
 *
 * ponytail: the job registry is in-memory, so a restart forgets jobs (a
 * honkbox job keeps running upstream and is visible on the honkbox panel);
 * persist it only if operators need cross-restart progress.
 */

import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import fsPromises from "node:fs/promises";
import { isAbsolute, join, relative, resolve, } from "node:path";
import { assertLoopbackHfEndpoint, assertSourceEnabled, resolveHfEndpoint, } from "../../config/model-sources";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getHonkboxCapabilities, type HonkboxCapabilities, } from "../../integrations/honkbox/capabilities";
import { createHonkboxCatalogSearchBridge, } from "../../integrations/honkbox/catalog-search";
import {
  createHonkboxDownloadClient,
  type HonkboxDownloadClient,
} from "../../integrations/honkbox/downloads";
import { type HonkboxEndpoint, resolveHonkboxEndpoint, } from "../../integrations/honkbox/endpoint";
import {
  createHonkboxModelLifecycleBridge,
  type HonkboxModelLifecycleBridge,
} from "../../integrations/honkbox/model-lifecycle";
import { fitForModels, type ModelFit, } from "../../models/fit-lookup";
import {
  COMFYUI_MODEL_FOLDERS,
  COMFYUI_MODEL_ROLES,
  type ComfyUIModelRole,
} from "../providers/comfyui-model-discovery";
import { cloneRecord, } from "./clone-record";
import { type DirectDownloadFile, downloadSourceFiles, } from "./direct-download";
import { OPENFACE_HANDOFF_NOTE, OPENFACE_MANIFEST_ONLY_NOTE, } from "./openface-source";
import {
  createHuggingFaceSource,
  getModelSource,
  type ModelSource,
  type ModelSourceId,
  type SourceFileEntry,
} from "./source";

/** Environment variable holding the local ComfyUI `models/` directory. */
export const COMFYUI_MODELS_DIR_ENV = "LOOP_LORE_COMFYUI_MODELS_DIR";

/** Environment variable holding the HuggingFace credential (never returned). */
export const HF_TOKEN_ENV = "HF_TOKEN";

/** Finished jobs kept for polling before the oldest are pruned. */
const RETAINED_JOBS = 64;

/** One acquisition request, shared by plan, start and the route schema. */
export interface ModelDownloadRequest {
  /** `owner/name` repo on the selected source; defaults to `huggingface`. */
  repo: string;
  /** Model source to acquire from; defaults to `huggingface`. */
  source?: ModelSourceId;
  /** ComfyUI model role (`checkpoint`, `loras`, `vae`, …). */
  role: string;
  /** Explicit ComfyUI folder; defaults to the first existing role folder. */
  folder?: string;
  /** Branch, tag or commit; defaults to `main`. */
  revision?: string;
  /** Exact repo files; mutually narrowing with the pattern lists. */
  files?: readonly string[];
  /** HF tree-plan include globs. */
  allowPatterns?: readonly string[];
  /** HF tree-plan exclude globs. */
  ignorePatterns?: readonly string[];
  /** Expected SHA-256; only meaningful for a single file. */
  expectedSha256?: string;
  /** Per-file cap in bytes. */
  maxFileBytes?: number;
  /** Whole-job cap in bytes. */
  maxTotalBytes?: number;
  /** Replace an existing destination file instead of failing on mismatch. */
  overwrite?: boolean;
}

/** One planned file with its local presence. */
export interface ModelDownloadFilePlan {
  path: string;
  sizeBytes?: number;
  sha256?: string;
  /** A file already exists at the destination path. */
  existing: boolean;
}

/** Dry-run plan: nothing is written. */
export interface ModelDownloadPlan {
  /** Where the download would run. */
  backend: "direct" | "honkbox";
  source: ModelSourceId;
  repo: string;
  role: ComfyUIModelRole;
  folder: string;
  /** Local destination directory (direct downloads only). */
  directory?: string;
  revision: string;
  files: readonly ModelDownloadFilePlan[];
  totalBytes: number;
  /** Free bytes on the models filesystem when it could be read. */
  diskFreeBytes?: number;
  /** `null` when free space or sizes are unknown. */
  fitsOnDisk: boolean | null;
  /** Cached llmfit verdict for the repo id, when one matches. */
  fit: ModelFit | null;
  /** Upstream honkbox plan, verbatim, when the managed path was chosen. */
  honkbox?: unknown;
  notes: readonly string[];
}

/** Named failure classes the route maps to HTTP statuses. */
export type ModelDownloadErrorCode = "invalid" | "not-configured" | "conflict" | "not-found" | "upstream";

/** Plan outcome. */
export type ModelDownloadPlanResult =
  | { ok: true; plan: ModelDownloadPlan }
  | { ok: false; error: string; code: ModelDownloadErrorCode };

/** Job lifecycle state. */
export type ModelDownloadJobState = "running" | "done" | "failed" | "cancelled";

/** Observable download job. */
export interface ModelDownloadJobView {
  id: string;
  backend: "direct" | "honkbox";
  source: ModelSourceId;
  state: ModelDownloadJobState;
  repo: string;
  role: ComfyUIModelRole;
  folder: string;
  directory?: string;
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  startedAt: number;
  finishedAt?: number;
  /** Failure reason (sanitized; never carries the token). */
  error?: string;
  /** Last upstream honkbox download state, for managed jobs. */
  upstreamState?: string;
}

/** Job outcome wrapper. */
export type ModelDownloadJobResult =
  | { ok: true; job: ModelDownloadJobView }
  | { ok: false; error: string; code: ModelDownloadErrorCode };

/** Service options; the test seams are optional. */
export interface ModelDownloadServiceOptions {
  database: Kysely<DB>;
  config: Config;
  /** Models root override; defaults to the environment variable. */
  modelsRoot?: string;
  /** Environment snapshot; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Transport seam for HF and honkbox calls. */
  fetchImpl?: typeof fetch;
  /** Job id seam. */
  idFactory?: () => string;
  /** Clock seam. */
  now?: () => number;
  /** Set false to skip the honkbox preference probe (tests without honkbox). */
  honkbox?: boolean;
  /** HuggingFace endpoint origin override (validated loopback proxy). */
  hfEndpoint?: string;
}

/** Resolved destination under the models root. */
export interface ComfyUIDestination {
  folder: string;
  directory: string;
}

/** Destination outcome. */
export type DestinationResult =
  | { ok: true; destination: ComfyUIDestination }
  | { ok: false; error: string };

/** The service surface the route consumes. */
export interface ModelDownloadService {
  plan: (request: ModelDownloadRequest,) => Promise<ModelDownloadPlanResult>;
  start: (request: ModelDownloadRequest,) => Promise<ModelDownloadJobResult>;
  get: (id: string,) => Promise<ModelDownloadJobResult>;
  list: () => ModelDownloadJobView[];
  cancel: (id: string,) => Promise<ModelDownloadJobResult>;
}

/** Internal honkbox handles for one configured instance. */
interface HonkboxTarget {
  endpoint: HonkboxEndpoint;
  capabilities: HonkboxCapabilities | undefined;
  client: HonkboxDownloadClient;
  bridge: HonkboxModelLifecycleBridge;
}

/** Mutable job plus its cancellation and upstream handles. */
interface ActiveJob {
  view: ModelDownloadJobView;
  destinationKey: string;
  controller?: AbortController;
  honkbox?: {
    client: HonkboxDownloadClient;
    bridge: HonkboxModelLifecycleBridge;
    id: string;
  };
}

/** Per-service mutable state. */
interface ServiceState {
  opts: ModelDownloadServiceOptions;
  /** Resolved environment snapshot (opts.env or process.env). */
  env: Record<string, string | undefined>;
  jobs: Map<string, ActiveJob>;
  activeDestinations: Set<string>;
  hfEndpoint?: string;
}

/**
 * @param env - environment snapshot
 * @returns the absolute ComfyUI models root, or undefined when unset
 */
export function resolveComfyUIModelsRoot(env: Record<string, string | undefined> = process.env,): string | undefined {
  const raw = env[COMFYUI_MODELS_DIR_ENV]?.trim();
  return raw ? resolve(raw,) : undefined;
}

/**
 * @param value - candidate role string from a request
 * @returns whether it names a known ComfyUI model role
 */
export function isComfyUIModelRole(value: string,): value is ComfyUIModelRole {
  return (COMFYUI_MODEL_ROLES as readonly string[]).includes(value,);
}

/** @param path - file or directory @returns whether it is an existing directory */
async function isDirectory(path: string,): Promise<boolean> {
  const info = await fsPromises.stat(path,).catch(() => undefined);
  return info?.isDirectory() ?? false;
}

/** @param value - folder name from the registry or a request @returns whether it is one plain path segment */
function isPlainFolderName(value: string,): boolean {
  return value.length > 0 && value.length <= 128 && value !== "." && value !== ".." && !/[/\\\0]/.test(value,);
}

/**
 * Resolve the destination folder for a role through the registry table.
 * @param opts - models root, role, optional explicit folder and registry folders
 * @returns the folder plus its absolute directory, or a failure
 */
export async function resolveComfyUIDestination(opts: {
  modelsRoot: string;
  role: ComfyUIModelRole;
  folder?: string;
  availableFolders?: readonly string[];
},): Promise<DestinationResult> {
  const root = resolve(opts.modelsRoot,);
  const roleFolders = COMFYUI_MODEL_FOLDERS[opts.role];
  let folder: string | undefined;

  if (opts.folder !== undefined) {
    const known = roleFolders.includes(opts.folder,) ||
      (opts.availableFolders?.includes(opts.folder,) ?? false);

    if (!known || !isPlainFolderName(opts.folder,)) {
      return { ok: false, error: `folder "${opts.folder}" is not a ${opts.role} folder`, };
    }

    folder = opts.folder;
  } else {
    for (const candidate of roleFolders) {
      if (await isDirectory(join(root, candidate,),)) {
        folder = candidate;
        break;
      }
    }

    folder ??= roleFolders[0];
  }

  if (folder === undefined || !isPlainFolderName(folder,)) {
    return { ok: false, error: "no safe destination folder for the role", };
  }

  const directory = resolve(root, folder,);
  const rel = relative(root, directory,);
  if (rel.length === 0 || rel.startsWith("..",) || isAbsolute(rel,)) {
    return { ok: false, error: "destination escapes the ComfyUI models root", };
  }

  return { ok: true, destination: { folder, directory, }, };
}

/**
 * @param pattern - HF-style glob (`*`, `**`, `?`)
 * @returns an anchored regular expression
 */
function globToRegExp(pattern: string,): RegExp {
  let out = "^";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern.charAt(index,);
    if (char === "*") {
      if (pattern.charAt(index + 1,) === "*") {
        out += ".*";
        index++;
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&",);
    }
  }

  return new RegExp(`${out}$`,);
}

/**
 * @param entries - full repo tree
 * @param request - files/pattern selection
 * @returns the selected entries, or a failure when nothing matched
 */
function selectSourceFiles(
  entries: readonly SourceFileEntry[],
  request: ModelDownloadRequest,
): { ok: true; files: SourceFileEntry[] } | { ok: false; error: string } {
  const requested = request.files ? new Set(request.files,) : undefined;
  if (requested) {
    const known = new Set(entries.map((entry,) => entry.path),);
    for (const path of requested) {
      if (!known.has(path,)) { return { ok: false, error: `file not found in repo: ${path}`, }; }
    }
  }

  const allow = (request.allowPatterns ?? []).map(globToRegExp,);
  const ignore = (request.ignorePatterns ?? []).map(globToRegExp,);
  const files = entries.filter((entry,) =>
    (requested === undefined || requested.has(entry.path,)) &&
    (allow.length === 0 || allow.some((pattern,) => pattern.test(entry.path,))) &&
    !ignore.some((pattern,) => pattern.test(entry.path,))
  );

  if (files.length === 0) { return { ok: false, error: "no files matched the request", }; }
  return { ok: true, files, };
}

/**
 * @param path - existing directory
 * @returns free bytes on its filesystem, or undefined when unreadable
 */
async function freeBytes(path: string,): Promise<number | undefined> {
  const stats = await fsPromises.statfs(path,).catch(() => undefined);
  return stats ? Number(stats.bavail,) * Number(stats.bsize,) : undefined;
}

/**
 * Resolve the configured honkbox instance and its download/read clients.
 * @param state - service state
 * @returns the target, or undefined when honkbox is not configured
 */
async function honkboxTarget(state: ServiceState,): Promise<HonkboxTarget | undefined> {
  if (state.opts.honkbox === false) { return undefined; }
  const endpoint = await resolveHonkboxEndpoint({ config: state.opts.config, database: state.opts.database, },)
    .catch(() => undefined);

  if (!endpoint?.baseUrl) { return undefined; }

  const probe = await getHonkboxCapabilities(endpoint,).catch(() => undefined);
  const capabilities = probe?.ok ? probe.capabilities : undefined;
  const transport = state.opts.fetchImpl ? { fetchFn: state.opts.fetchImpl, } : {};
  return {
    endpoint,
    capabilities,
    client: createHonkboxDownloadClient({
      baseUrl: endpoint.baseUrl,
      ...(endpoint.apiKey !== undefined ? { apiKey: endpoint.apiKey, } : {}),
      ...(capabilities !== undefined ? { capabilities, } : {}),
      ...transport,
    },),
    bridge: createHonkboxModelLifecycleBridge({
      baseUrl: endpoint.baseUrl,
      ...(endpoint.apiKey !== undefined ? { apiKey: endpoint.apiKey, } : {}),
      ...(capabilities !== undefined ? { capabilities, } : {}),
      ...transport,
    },),
  };
}

/**
 * @param target - configured honkbox instance
 * @param repo - repo id to look for
 * @param fetchImpl - transport seam
 * @returns whether the honkbox remote catalog hosts the repo
 */
async function isHonkboxHosted(target: HonkboxTarget, repo: string, fetchImpl?: typeof fetch,): Promise<boolean> {
  const search = createHonkboxCatalogSearchBridge({
    baseUrl: target.endpoint.baseUrl,
    ...(target.endpoint.apiKey !== undefined ? { apiKey: target.endpoint.apiKey, } : {}),
    ...(target.capabilities !== undefined ? { capabilities: target.capabilities, } : {}),
    ...(fetchImpl ? { fetchFn: fetchImpl, } : {}),
  },);

  const outcome = await search.searchCatalog(repo, { limit: 10, },).catch(() => undefined);
  if (!outcome?.ok) { return false; }
  const needle = repo.toLowerCase();
  return outcome.data.results.some((row,) => row.modelId.toLowerCase() === needle);
}

/**
 * @param state - service state
 * @param repo - repo id
 * @returns the cached llmfit verdict for the repo id (null when none)
 */
async function fitForRepo(state: ServiceState, repo: string,): Promise<ModelFit | null> {
  const verdicts = await fitForModels(state.opts.database, [repo,],).catch(() => new Map<string, ModelFit | null>());
  return verdicts.get(repo,) ?? null;
}

/**
 * Plan a direct source download into the resolved ComfyUI folder.
 * @param state - service state
 * @param request - validated request
 * @param role - validated role
 * @param revision - normalized revision
 * @param source - resolved model source
 * @returns the plan or a failure
 */
async function planDirect(
  state: ServiceState,
  request: ModelDownloadRequest,
  role: ComfyUIModelRole,
  revision: string,
  source: ModelSource,
): Promise<ModelDownloadPlanResult> {
  const modelsRoot = state.opts.modelsRoot ?? resolveComfyUIModelsRoot(state.env,);
  if (!modelsRoot) {
    return { ok: false, code: "not-configured", error: `${COMFYUI_MODELS_DIR_ENV} is not set`, };
  }

  const destination = await resolveComfyUIDestination({
    modelsRoot,
    role,
    ...(request.folder !== undefined ? { folder: request.folder, } : {}),
  },);

  if (!destination.ok) { return { ok: false, code: "invalid", error: destination.error, }; }

  const token = source.tokenEnv ? state.env[source.tokenEnv] : undefined;
  const listing = await source.list({
    repo: request.repo,
    revision,
    ...(token ? { token, } : {}),
    ...(state.opts.fetchImpl ? { fetchImpl: state.opts.fetchImpl, } : {}),
  },);

  if (!listing.ok) { return { ok: false, code: "upstream", error: listing.error, }; }

  const effectiveRevision = listing.revision;
  const selected = selectSourceFiles(listing.files, request,);
  if (!selected.ok) { return { ok: false, code: "invalid", error: selected.error, }; }
  if (request.expectedSha256 !== undefined && selected.files.length !== 1) {
    return { ok: false, code: "invalid", error: "expectedSha256 requires exactly one selected file", };
  }

  const files: ModelDownloadFilePlan[] = [];
  for (const entry of selected.files) {
    const finalPath = resolve(destination.destination.directory, entry.path,);
    const rel = relative(destination.destination.directory, finalPath,);
    if (rel.startsWith("..",) || isAbsolute(rel,)) {
      return { ok: false, code: "invalid", error: `file escapes the destination: ${entry.path}`, };
    }

    const info = await fsPromises.stat(finalPath,).catch(() => undefined);
    files.push({
      path: entry.path,
      ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes, } : {}),
      ...(entry.sha256 !== undefined ? { sha256: entry.sha256, } : {}),
      existing: info?.isFile() ?? false,
    },);
  }

  const totalBytes = files.reduce((sum, file,) => sum + (file.sizeBytes ?? 0), 0,);
  const diskFreeBytes = await freeBytes(modelsRoot,);
  const notes: string[] = [];
  if (source.id === "openface") {
    notes.push(OPENFACE_MANIFEST_ONLY_NOTE, OPENFACE_HANDOFF_NOTE,);
    for (const entry of selected.files) {
      const facts = [entry.path,];
      if (entry.sha256 !== undefined) { facts.push(`sha256=${entry.sha256}`,); }
      if (entry.infohash !== undefined) { facts.push(`infohash=${entry.infohash}`,); }
      notes.push(`file: ${facts.join(" ",)}`,);
    }
  } else {
    if (!token && source.tokenEnv) { notes.push(`${source.tokenEnv} is not set; gated repos will fail`,); }
    if (files.some((file,) => file.sha256 === undefined)) {
      notes.push("repo tree publishes no sha256 for non-LFS files; size is the only check there",);
    }
  }

  return {
    ok: true,
    plan: {
      backend: "direct",
      source: source.id,
      repo: request.repo,
      role,
      folder: destination.destination.folder,
      directory: destination.destination.directory,
      revision: effectiveRevision,
      files,
      totalBytes,
      ...(diskFreeBytes !== undefined ? { diskFreeBytes, } : {}),
      fitsOnDisk: diskFreeBytes === undefined ? null : totalBytes <= diskFreeBytes,
      fit: await fitForRepo(state, request.repo,),
      notes,
    },
  };
}

/**
 * Plan a managed honkbox download for a hosted repo.
 * @param state - service state
 * @param request - validated request
 * @param role - validated role
 * @param revision - normalized revision
 * @param target - configured honkbox instance
 * @param source - resolved model source (huggingface or modelscope)
 * @returns the plan or a failure
 */
async function planHonkbox(
  state: ServiceState,
  request: ModelDownloadRequest,
  role: ComfyUIModelRole,
  revision: string,
  target: HonkboxTarget,
  source: ModelSource,
): Promise<ModelDownloadPlanResult> {
  const folder = request.folder ?? COMFYUI_MODEL_FOLDERS[role][0];
  if (folder === undefined || !isPlainFolderName(folder,)) {
    return { ok: false, code: "invalid", error: "no safe destination folder for the role", };
  }

  const tokenEnv = source.tokenEnv && state.env[source.tokenEnv] ? source.tokenEnv : undefined;
  const singleFile = request.files?.length === 1 ? request.files[0] : undefined;
  const isHf = source.id === "huggingface";
  const provider = isHf ? undefined : "model_scope";
  // HF: honkbox pins revisions to a 40-hex commit. ModelScope: pass through as-is
  // (builder allows non-HF revisions; honkbox model_scope owns semantics).
  const revisionForHonkbox = isHf ? (/^[0-9a-f]{40}$/.test(revision,) ? revision : undefined) : (revision || undefined);
  const outcome = await target.client.createDownload({
    repo: request.repo,
    kind: "sd",
    destinationRoot: folder,
    ...(singleFile !== undefined ? { path: singleFile, } : {}),
    ...(request.files && request.files.length > 1 ? { allowPatterns: request.files, } : {}),
    ...(request.allowPatterns ? { allowPatterns: request.allowPatterns, } : {}),
    ...(request.ignorePatterns ? { ignorePatterns: request.ignorePatterns, } : {}),
    ...(provider !== undefined ? { provider, } : {}),
    ...(revisionForHonkbox !== undefined ? { revision: revisionForHonkbox, } : {}),
    ...(tokenEnv !== undefined ? { tokenEnv, } : {}),
    ...(request.expectedSha256 !== undefined ? { expectedSha256: request.expectedSha256, } : {}),
    dryRun: true,
  },);

  if (!outcome.ok || outcome.dryRun !== true) {
    const reason = outcome.ok ? "unexpected response" : outcome.reason;
    return { ok: false, code: "upstream", error: `honkbox download plan failed: ${reason}`, };
  }

  const files: ModelDownloadFilePlan[] = outcome.data.files.map((file,) => ({
    path: file.path,
    ...(file.bytesTotal !== undefined ? { sizeBytes: file.bytesTotal, } : {}),
    ...(file.expectedSha256 !== undefined ? { sha256: file.expectedSha256, } : {}),
    existing: false,
  }));

  const notes: string[] = ["honkbox hosts this model; the managed download runs under honkbox's models root",];
  if (isHf && !/^[0-9a-f]{40}$/.test(revision,)) {
    notes.push("honkbox pins hf revisions by 40-hex commit; the requested revision was omitted",);
  }

  return {
    ok: true,
    plan: {
      backend: "honkbox",
      source: source.id,
      repo: request.repo,
      role,
      folder,
      revision,
      files,
      totalBytes: files.reduce((sum, file,) => sum + (file.sizeBytes ?? 0), 0,),
      fitsOnDisk: null,
      fit: await fitForRepo(state, request.repo,),
      honkbox: outcome.data,
      notes,
    },
  };
}

/**
 * @param state - service state
 * @param request - raw request
 * @returns a full dry-run plan
 */
async function planRequest(state: ServiceState, request: ModelDownloadRequest,): Promise<ModelDownloadPlanResult> {
  let sourceId: ModelSourceId;
  try {
    sourceId = assertSourceEnabled(state.opts.config, request.source,);
  } catch (error) {
    return { ok: false, code: "invalid", error: error instanceof Error ? error.message : "invalid model source", };
  }

  const source = resolveServiceSource(state, sourceId,);
  let repo: string;
  try {
    repo = source.assertRepo(request.repo,);
  } catch (error) {
    return { ok: false, code: "invalid", error: error instanceof Error ? error.message : "invalid repo", };
  }

  if (!isComfyUIModelRole(request.role,)) {
    return { ok: false, code: "invalid", error: `unknown ComfyUI model role: ${request.role}`, };
  }

  const role = request.role;

  let revision: string;
  try {
    revision = source.normalizeRevision(request.revision,);
  } catch (error) {
    return { ok: false, code: "invalid", error: error instanceof Error ? error.message : "invalid revision", };
  }

  if (request.expectedSha256 !== undefined && !/^[0-9a-f]{64}$/.test(request.expectedSha256,)) {
    return { ok: false, code: "invalid", error: "expectedSha256 must be 64 lowercase hex characters", };
  }

  if (request.files?.length === 0) {
    return { ok: false, code: "invalid", error: "files must name at least one file", };
  }

  const normalized = { ...request, repo, source: source.id, };
  // honkbox hosts HuggingFace and ModelScope repos (managed download pass-through).
  if (source.id === "huggingface" || source.id === "modelscope") {
    const target = await honkboxTarget(state,);
    if (target && await isHonkboxHosted(target, repo, state.opts.fetchImpl,)) {
      return planHonkbox(state, normalized, role, revision, target, source,);
    }
  }

  return planDirect(state, normalized, role, revision, source,);
}

/** @param state - service state @param job - active job @returns void; releases the destination lock, stamps the finish time and prunes old jobs */
function finishJob(state: ServiceState, job: ActiveJob,): void {
  job.view.finishedAt ??= state.opts.now?.() ?? Date.now();
  state.activeDestinations.delete(job.destinationKey,);
  const finished = [...state.jobs.entries(),].filter(([, entry,],) => entry.view.finishedAt !== undefined);
  for (const [id,] of finished.slice(0, Math.max(0, finished.length - RETAINED_JOBS,),)) { state.jobs.delete(id,); }
}

/**
 * Run the direct download in the background and fold its outcome into the job.
 * @param state - service state
 * @param job - the registered job
 * @param request - original request
 * @param plan - the plan being executed
 */
async function runDirectJob(
  state: ServiceState,
  job: ActiveJob,
  request: ModelDownloadRequest,
  plan: ModelDownloadPlan,
): Promise<void> {
  const controller = new AbortController();
  job.controller = controller;
  const files: DirectDownloadFile[] = plan.files.map((file,) => ({
    path: file.path,
    ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes, } : {}),
    ...(file.sha256 !== undefined ? { sha256: file.sha256, } : {}),
  }));

  try {
    if (!plan.directory) {
      job.view.state = "failed";
      job.view.error = "direct plan without a destination directory";
      return;
    }

    const source = resolveServiceSource(state, plan.source,);
    const sourceToken = source.tokenEnv ? state.env[source.tokenEnv] : undefined;
    const result = await downloadSourceFiles({
      source: plan.source,
      repo: plan.repo,
      revision: plan.revision,
      files,
      destinationDir: plan.directory,
      overwrite: request.overwrite ?? false,
      signal: controller.signal,
      ...(state.hfEndpoint ? { hfEndpoint: state.hfEndpoint, } : {}),
      ...(sourceToken ? { token: sourceToken, } : {}),
      ...(state.opts.fetchImpl ? { fetchImpl: state.opts.fetchImpl, } : {}),
      ...(request.maxFileBytes !== undefined ? { maxFileBytes: request.maxFileBytes, } : {}),
      ...(request.maxTotalBytes !== undefined ? { maxTotalBytes: request.maxTotalBytes, } : {}),
      onProgress: (progress,) => {
        job.view.bytesDone = progress.totalBytes;
        job.view.filesDone = progress.completedFiles;
      },
    },);

    if (result.ok) {
      job.view.state = "done";
      job.view.filesDone = result.files.length;
      job.view.bytesDone = result.totalBytes;
    } else if (result.cancelled) {
      job.view.state = "cancelled";
    } else {
      job.view.state = "failed";
      job.view.error = result.error;
    }
  } catch (error) {
    job.view.state = "failed";
    job.view.error = error instanceof Error ? error.message : String(error,);
  } finally {
    finishJob(state, job,);
  }
}

/**
 * Create the managed honkbox download in the background.
 * @param state - service state
 * @param job - the registered job
 * @param request - original request
 * @param plan - the honkbox plan being executed
 */
async function runHonkboxJob(
  state: ServiceState,
  job: ActiveJob,
  request: ModelDownloadRequest,
  plan: ModelDownloadPlan,
): Promise<void> {
  const target = await honkboxTarget(state,);
  if (!target) {
    job.view.state = "failed";
    job.view.error = "honkbox is not configured";
    finishJob(state, job,);
    return;
  }

  const source = getModelSource(plan.source,);
  const tokenEnv = source.tokenEnv && state.env[source.tokenEnv] ? source.tokenEnv : undefined;
  const singleFile = request.files?.length === 1 ? request.files[0] : undefined;
  const isHf = plan.source === "huggingface";
  const provider = isHf ? undefined : "model_scope";
  // HF: honkbox pins revisions to a 40-hex commit. ModelScope: pass through as-is.
  const revisionForHonkbox = isHf
    ? (/^[0-9a-f]{40}$/.test(plan.revision,) ? plan.revision : undefined)
    : (plan.revision || undefined);

  const outcome = await target.client.createDownload({
    repo: plan.repo,
    kind: "sd",
    destinationRoot: plan.folder,
    ...(singleFile !== undefined ? { path: singleFile, } : {}),
    ...(request.files && request.files.length > 1 ? { allowPatterns: request.files, } : {}),
    ...(request.allowPatterns ? { allowPatterns: request.allowPatterns, } : {}),
    ...(request.ignorePatterns ? { ignorePatterns: request.ignorePatterns, } : {}),
    ...(provider !== undefined ? { provider, } : {}),
    ...(revisionForHonkbox !== undefined ? { revision: revisionForHonkbox, } : {}),
    ...(tokenEnv !== undefined ? { tokenEnv, } : {}),
    ...(request.expectedSha256 !== undefined ? { expectedSha256: request.expectedSha256, } : {}),
  },);

  if (!outcome.ok || outcome.dryRun !== false) {
    job.view.state = "failed";
    job.view.error = `honkbox download failed: ${outcome.ok ? "unexpected response" : outcome.reason}`;
    finishJob(state, job,);
    return;
  }

  job.honkbox = { client: target.client, bridge: target.bridge, id: outcome.data.id, };
  job.view.upstreamState = outcome.data.state;
}

/**
 * Create the acquisition service bound to one admin route instance.
 * @param opts - database, config and optional seams
 * @returns the service
 */
function resolveServiceSource(state: ServiceState, sourceId: ModelSourceId,): ModelSource {
  if (sourceId === "huggingface") {
    return createHuggingFaceSource(state.hfEndpoint ? { endpoint: state.hfEndpoint, } : undefined,);
  }

  return getModelSource(sourceId,);
}

export function createModelDownloadService(opts: ModelDownloadServiceOptions,): ModelDownloadService {
  const hfEndpoint = opts.hfEndpoint ? assertLoopbackHfEndpoint(opts.hfEndpoint,) : resolveHfEndpoint(opts.config,);
  const state: ServiceState = {
    opts,
    env: opts.env ?? process.env,
    jobs: new Map(),
    activeDestinations: new Set(),
    ...(hfEndpoint ? { hfEndpoint, } : {}),
  };

  const start = async (request: ModelDownloadRequest,): Promise<ModelDownloadJobResult> => {
    if (request.source === "openface") {
      return { ok: false, code: "invalid", error: `${OPENFACE_MANIFEST_ONLY_NOTE}; ${OPENFACE_HANDOFF_NOTE}`, };
    }

    const planned = await planRequest(state, request,);
    if (!planned.ok) { return planned; }
    const plan = planned.plan;
    if (plan.fitsOnDisk === false) {
      return { ok: false, code: "conflict", error: "not enough free disk space for the planned files", };
    }

    const destinationKey = plan.directory ?? `honkbox:${plan.folder}`;
    if (state.activeDestinations.has(destinationKey,)) {
      return { ok: false, code: "conflict", error: "a download for this destination is already running", };
    }

    const id = opts.idFactory?.() ?? randomUUID();
    const job: ActiveJob = {
      destinationKey,
      view: {
        id,
        backend: plan.backend,
        source: plan.source,
        state: "running",
        repo: plan.repo,
        role: plan.role,
        folder: plan.folder,
        ...(plan.directory !== undefined ? { directory: plan.directory, } : {}),
        filesTotal: plan.files.length,
        filesDone: 0,
        bytesTotal: plan.totalBytes,
        bytesDone: 0,
        startedAt: opts.now?.() ?? Date.now(),
      },
    };

    state.jobs.set(id, job,);
    state.activeDestinations.add(destinationKey,);
    if (plan.backend === "honkbox") {
      void runHonkboxJob(state, job, request, plan,);
    } else {
      void runDirectJob(state, job, request, plan,);
    }

    return { ok: true, job: { ...job.view, }, };
  };

  const get = async (id: string,): Promise<ModelDownloadJobResult> => {
    const job = state.jobs.get(id,);
    if (!job) { return { ok: false, code: "not-found", error: "unknown download job", }; }

    if (job.honkbox && job.view.state === "running") {
      const read = await job.honkbox.bridge.getDownload(job.honkbox.id,);
      const row = read.ok ? cloneRecord(read.data,) : undefined;
      const upstreamState = typeof row?.["state"] === "string" ? row["state"] : undefined;
      if (upstreamState !== undefined) {
        job.view.upstreamState = upstreamState;
        if (upstreamState === "done") {
          job.view.state = "done";
          finishJob(state, job,);
        } else if (upstreamState === "failed" || upstreamState === "error") {
          job.view.state = "failed";
          job.view.error = "honkbox download failed";
          finishJob(state, job,);
        } else if (upstreamState === "cancelled") {
          job.view.state = "cancelled";
          finishJob(state, job,);
        }
      }
    }

    return { ok: true, job: { ...job.view, }, };
  };

  const cancel = async (id: string,): Promise<ModelDownloadJobResult> => {
    const job = state.jobs.get(id,);
    if (!job) { return { ok: false, code: "not-found", error: "unknown download job", }; }
    if (job.view.state !== "running") { return { ok: true, job: { ...job.view, }, }; }

    if (job.honkbox) {
      const outcome = await job.honkbox.client.cancelDownload(job.honkbox.id,);
      if (!outcome.ok) {
        return { ok: false, code: "upstream", error: `honkbox cancel failed: ${outcome.reason}`, };
      }

      job.view.state = "cancelled";
      finishJob(state, job,);
    } else {
      // The direct runner owns the final state: it settles as "cancelled"
      // only after the partial file is removed.
      job.controller?.abort();
    }

    return { ok: true, job: { ...job.view, }, };
  };

  return {
    plan: (request,) => planRequest(state, request,),
    start,
    get,
    cancel,
    list: () => [...state.jobs.values(),].map((job,) => ({ ...job.view, })),
  };
}
