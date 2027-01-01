// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ponytail: resolve+download-plan is fetched per openFile; cache only if multi-file
// Hugging Bay downloads become a real hot path (they're rare and the JSON is tiny).

/**
 * Hugging Bay source adapter: resolve repo to artifact, read the download-plan,
 * and open a verified-download stream via the signed 302 + completion callback.
 */

import { proxyForUrl, safeFetch, } from "../../utils/safe-fetch";
import { cloneRecord, } from "./clone-record";
import { assertHfRepo, assertHfRepoPath, normalizeHfRevision, } from "./hf-source";
import {
  HUGGINGBAY_API_ORIGIN,
  HUGGINGBAY_TOKEN_ENV,
  isAllowedHuggingBayHost,
  openHuggingBaySignedDownload,
} from "./huggingbay-download";

export { HUGGINGBAY_API_ORIGIN, HUGGINGBAY_TOKEN_ENV, };

const HUGGINGBAY_DEFAULT_REVISION = "main";
const LIST_TIMEOUT_MS = 30_000;
const LIST_MAX_BYTES = 64 * 1024 * 1024;

interface HuggingBayFileEntry {
  path: string;
  sizeBytes?: number;
  sha256?: string;
  downloadUrl?: string;
}

interface HuggingBayListOptions {
  repo: string;
  revision?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

type HuggingBayListResult =
  | { ok: true; files: HuggingBayFileEntry[]; revision: string }
  | { ok: false; error: string; status?: number };

interface HuggingBayOpenOptions {
  repo: string;
  revision: string;
  path: string;
  token?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

interface HuggingBayOpenResult {
  response: Response;
  onVerified?: () => Promise<void>;
}

interface HuggingBaySource {
  readonly id: "huggingbay";
  readonly defaultRevision: string;
  readonly tokenEnv: string;
  readonly hostLabel: string;
  assertRepo(repo: string,): string;
  normalizeRevision(revision: string | undefined,): string;
  resolveUrl(repo: string, revision: string, path: string,): string;
  isAllowedHost(host: string,): boolean;
  isAuthHost(host: string,): boolean;
  list(opts: HuggingBayListOptions,): Promise<HuggingBayListResult>;
  openFile(opts: HuggingBayOpenOptions,): Promise<HuggingBayOpenResult>;
}

interface DownloadPlan {
  schemaVersion: string;
  downloadReady: boolean;
  serveVerdict?: string;
  files: HuggingBayFileEntry[];
}

async function fetchJson(
  url: string,
  opts: { token?: string; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<{ ok: true; data: unknown } | { ok: false; error: string; status?: number }> {
  const result = await safeFetch<unknown>(url, {
    method: "GET",
    headers: opts.token ? { authorization: `Bearer ${opts.token}`, } : {},
    maxSize: LIST_MAX_BYTES,
    timeout: LIST_TIMEOUT_MS,
    redirect: "manual",
    proxy: proxyForUrl(url,),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    ...(opts.signal ? { signal: opts.signal, } : {}),
  },);

  if (!result.ok) {
    return {
      ok: false,
      error: result.status !== undefined
        ? `Hugging Bay request failed [${result.status}]`
        : "Hugging Bay request failed",
      ...(result.status !== undefined ? { status: result.status, } : {}),
    };
  }

  return { ok: true, data: result.data, };
}

async function resolveArtifactId(
  repo: string,
  opts: { token?: string; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<{ ok: true; artifactId: string } | { ok: false; error: string; status?: number }> {
  const url = `${HUGGINGBAY_API_ORIGIN}/api/v1/resolve?repo=${encodeURIComponent(repo,)}`;
  const result = await fetchJson(url, opts,);
  if (!result.ok) { return result; }

  const root = cloneRecord(result.data,);
  const artifactId = root?.["artifactId"];

  if (typeof artifactId !== "string" || artifactId.length === 0) {
    return { ok: false, error: "Hugging Bay resolve response missing artifactId", };
  }

  return { ok: true, artifactId, };
}

function parseDownloadPlan(data: unknown,): { ok: true; plan: DownloadPlan } | { ok: false; error: string } {
  const root = cloneRecord(data,);
  if (!root) { return { ok: false, error: "malformed Hugging Bay download-plan response", }; }

  if (root["schemaVersion"] !== "hugging-bay.artifact-download-plan.v1") {
    return { ok: false, error: "unsupported Hugging Bay download-plan schema version", };
  }

  const serve = cloneRecord(root["serve"],);
  const downloadReady = serve?.["downloadReady"] === true;
  const explanation = cloneRecord(root["serveExplanation"],);
  const serveVerdict = typeof explanation?.["serveVerdict"] === "string" ? explanation["serveVerdict"] : undefined;
  const rows = root["files"];

  if (!Array.isArray(rows,)) { return { ok: false, error: "malformed Hugging Bay download-plan response", }; }

  const files: HuggingBayFileEntry[] = [];

  for (const entry of rows) {
    const row = cloneRecord(entry,);
    if (!row) { return { ok: false, error: "malformed Hugging Bay download-plan response", }; }

    const path = row["path"];
    if (typeof path !== "string") { return { ok: false, error: "malformed Hugging Bay download-plan response", }; }

    try {
      assertHfRepoPath(path,);
    } catch {
      return { ok: false, error: "Hugging Bay download-plan entry carries an unsafe path", };
    }

    const sizeBytes = typeof row["sizeBytes"] === "number" ? row["sizeBytes"] : undefined;
    const sha256Value = row["sha256"];
    const sha256 = typeof sha256Value === "string" && /^[0-9a-f]{64}$/.test(sha256Value,) ? sha256Value : undefined;
    const downloadUrlValue = row["downloadUrl"];
    const downloadUrl = typeof downloadUrlValue === "string" && downloadUrlValue.length > 0
      ? downloadUrlValue
      : undefined;

    files.push({
      path,
      ...(sizeBytes !== undefined ? { sizeBytes, } : {}),
      ...(sha256 !== undefined ? { sha256, } : {}),
      ...(downloadUrl !== undefined ? { downloadUrl, } : {}),
    },);
  }

  return {
    ok: true,
    plan: {
      schemaVersion: "hugging-bay.artifact-download-plan.v1",
      downloadReady,
      ...(serveVerdict !== undefined ? { serveVerdict, } : {}),
      files,
    },
  };
}

async function fetchDownloadPlan(
  artifactId: string,
  opts: { token?: string; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<{ ok: true; plan: DownloadPlan } | { ok: false; error: string; status?: number }> {
  const url = `${HUGGINGBAY_API_ORIGIN}/api/v1/artifacts/${encodeURIComponent(artifactId,)}/download-plan`;
  const result = await fetchJson(url, opts,);
  if (!result.ok) { return result; }

  const parsed = parseDownloadPlan(result.data,);
  if (!parsed.ok) { return parsed; }
  return { ok: true, plan: parsed.plan, };
}

function notReadyError(plan: DownloadPlan,): string {
  const verdict = plan.serveVerdict ? ` (serveVerdict: ${plan.serveVerdict})` : "";
  return `Hugging Bay artifact has no hosted bytes${verdict}; check download-plan/serveExplanation or use another source`;
}

async function resolveReadyPlan(
  repo: string,
  opts: { token?: string; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<{ ok: true; plan: DownloadPlan } | { ok: false; error: string; status?: number }> {
  const resolved = await resolveArtifactId(repo, opts,);
  if (!resolved.ok) { return resolved; }

  const planResult = await fetchDownloadPlan(resolved.artifactId, opts,);
  if (!planResult.ok) { return planResult; }

  if (!planResult.plan.downloadReady) { return { ok: false, error: notReadyError(planResult.plan,), }; }

  return planResult;
}

export const huggingBaySource: HuggingBaySource = {
  id: "huggingbay",
  defaultRevision: HUGGINGBAY_DEFAULT_REVISION,
  tokenEnv: HUGGINGBAY_TOKEN_ENV,
  hostLabel: "Hugging Bay",
  assertRepo: assertHfRepo,
  normalizeRevision(revision,) {
    return normalizeHfRevision(revision, HUGGINGBAY_DEFAULT_REVISION,);
  },
  resolveUrl(repo, _revision, path,) {
    // Not used for downloads (openFile handles signed download-plan flow).
    return `${HUGGINGBAY_API_ORIGIN}/api/v1/resolve?repo=${encodeURIComponent(repo,)}&file=${
      encodeURIComponent(path,)
    }`;
  },
  isAllowedHost: isAllowedHuggingBayHost,
  isAuthHost(host,) {
    return host.toLowerCase() === "huggingbay.xyz";
  },
  async list(opts,) {
    let repo: string;
    let revision: string;

    try {
      repo = assertHfRepo(opts.repo,);
      revision = normalizeHfRevision(opts.revision, HUGGINGBAY_DEFAULT_REVISION,);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "invalid source coordinates", };
    }

    const planResult = await resolveReadyPlan(repo, {
      ...(opts.token !== undefined ? { token: opts.token, } : {}),
      ...(opts.signal ? { signal: opts.signal, } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    },);

    if (!planResult.ok) { return planResult; }

    const files: HuggingBayFileEntry[] = [];

    for (const file of planResult.plan.files) {
      if (!file.downloadUrl) {
        return { ok: false, error: `Hugging Bay download-plan missing downloadUrl for ${file.path}`, };
      }

      files.push({
        path: file.path,
        ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes, } : {}),
        ...(file.sha256 !== undefined ? { sha256: file.sha256, } : {}),
      },);
    }

    if (files.length === 0) { return { ok: false, error: "Hugging Bay download-plan has no files", }; }

    return { ok: true, files, revision, };
  },
  async openFile(opts,) {
    const repo = assertHfRepo(opts.repo,);
    const path = assertHfRepoPath(opts.path,);
    const planResult = await resolveReadyPlan(repo, {
      ...(opts.token !== undefined ? { token: opts.token, } : {}),
      ...(opts.signal ? { signal: opts.signal, } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    },);

    if (!planResult.ok) { throw new Error(planResult.error,); }

    const file = planResult.plan.files.find((entry,) => entry.path === path);
    if (!file) { throw new Error(`file not found in Hugging Bay download-plan: ${path}`,); }
    if (!file.downloadUrl) { throw new Error(`Hugging Bay download-plan missing downloadUrl for ${path}`,); }

    const opened = await openHuggingBaySignedDownload(file.downloadUrl, {
      ...(opts.token !== undefined ? { token: opts.token, } : {}),
      ...(opts.signal ? { signal: opts.signal, } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl, } : {}),
    },);

    if (!opened.ok) { throw new Error(opened.error,); }

    return opened.opened;
  },
};
