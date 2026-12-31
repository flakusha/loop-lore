// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * External transcript wrappers behind `lolo harness transcripts`. All call
 * existing admin-gated `/api/v1/harness/transcripts*` routes; import is the
 * only mutation and its `--yes` gate lives in bin/lolo.ts.
 */
import { lstatSync, writeFileSync, } from "node:fs";
import { resolve, } from "node:path";
import { call, type HarnessOptions, } from "./harness-client";
import type { HeadlessResult, } from "./headless";

/** Session listing filters; `source` is required by the route. */
export interface HarnessTranscriptSessionsOptions extends HarnessOptions {
  source: string;
  limit?: string;
  cursor?: string;
}

/** Preview/import target; `sessionId` is optional and omitted when unset. */
export interface HarnessTranscriptTargetOptions extends HarnessOptions {
  source: string;
  locator: string;
  sessionId?: string;
}

function targetBody(options: HarnessTranscriptTargetOptions,): Record<string, unknown> {
  const body: Record<string, unknown> = { source: options.source, locator: options.locator, };
  if (options.sessionId !== undefined && options.sessionId !== "") {
    body.sessionId = options.sessionId;
  }

  return body;
}

export function harnessTranscriptSources(
  options: HarnessOptions = {},
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/transcripts/sources", options,);
}

export function harnessTranscriptSessions(
  options: HarnessTranscriptSessionsOptions,
): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  params.set("source", options.source,);
  if (options.limit !== undefined && options.limit !== "") {
    params.set("limit", options.limit,);
  }

  if (options.cursor !== undefined && options.cursor !== "") {
    params.set("cursor", options.cursor,);
  }

  return call(`/api/v1/harness/transcripts/sessions?${params.toString()}`, options,);
}

export function harnessTranscriptPreview(
  options: HarnessTranscriptTargetOptions,
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/transcripts/preview", options, "POST", targetBody(options,),);
}

export function harnessTranscriptImport(
  options: HarnessTranscriptTargetOptions,
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/transcripts/import", options, "POST", targetBody(options,),);
}

export function harnessTranscriptImportGet(
  options: HarnessOptions & { id: string },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/transcripts/imports/${encodeURIComponent(options.id,)}`,
    options,
  );
}

/** Bounded search filters; `query` is required, the rest are optional. */
export interface HarnessTranscriptSearchOptions extends HarnessOptions {
  query: string;
  source?: string;
  sessionId?: string;
  limit?: string;
  scope?: string;
  caseSensitive?: boolean;
}

/** Export selection/format options; `source` is required. */
export interface HarnessTranscriptExportOptions extends HarnessOptions {
  source: string;
  locator?: string;
  sessionId?: string;
  format?: string;
  includeChildren?: boolean;
}

/** Search configured/imported transcript turns (admin route, read-only). */
export function harnessTranscriptSearch(
  options: HarnessTranscriptSearchOptions,
): Promise<HeadlessResult<unknown>> {
  const body: Record<string, unknown> = { query: options.query, };
  if (options.source !== undefined && options.source !== "") { body.source = options.source; }
  if (options.sessionId !== undefined && options.sessionId !== "") { body.sessionId = options.sessionId; }
  if (options.scope !== undefined && options.scope !== "") { body.scope = options.scope; }
  if (options.limit !== undefined && options.limit !== "") {
    const parsed = Number(options.limit,);
    if (Number.isFinite(parsed,)) { body.limit = parsed; }
  }

  if (options.caseSensitive === true) { body.caseSensitive = true; }
  return call("/api/v1/harness/transcripts/search", options, "POST", body,);
}

/** Request a normalized bounded export (content goes to stdout or `--out`). */
export function harnessTranscriptExport(
  options: HarnessTranscriptExportOptions,
): Promise<HeadlessResult<unknown>> {
  const body: Record<string, unknown> = { source: options.source, };
  if (options.locator !== undefined && options.locator !== "") { body.locator = options.locator; }
  if (options.sessionId !== undefined && options.sessionId !== "") { body.sessionId = options.sessionId; }
  if (options.format !== undefined && options.format !== "") { body.format = options.format; }
  if (options.includeChildren === true) { body.includeChildren = true; }
  return call("/api/v1/harness/transcripts/export", options, "POST", body,);
}

/** Result of routing export content to stdout or an `--out` file. */
export interface HarnessTranscriptExportOutputData {
  written: boolean;
  out?: string;
  bytes: number;
  content?: string;
}

/**
 * Route a normalized export payload to stdout data or an `--out` file.
 * bin/lolo.ts must require `--yes` before `--out`; this helper enforces the
 * same gate and returns status 2 so the CLI can exit with the import-style
 * confirmation error. Existing symlink targets are refused.
 */
export function writeTranscriptExportOutput(
  data: unknown,
  options: { out?: string; yes?: boolean } = {},
): HeadlessResult<HarnessTranscriptExportOutputData> {
  const envelope = (data ?? {}) as { export?: { content?: unknown }; content?: unknown };
  const content = typeof envelope.export?.content === "string"
    ? envelope.export.content
    : typeof envelope.content === "string"
    ? envelope.content
    : null;

  if (content === null) {
    return { ok: false, error: "export response is missing content", };
  }

  const bytes = Buffer.byteLength(content, "utf8",);
  if (options.out === undefined || options.out === "") {
    return { ok: true, data: { written: false, bytes, content, }, };
  }

  if (options.yes !== true) {
    return {
      ok: false,
      error: "writing transcript export with --out requires --yes to confirm",
      status: 2,
    };
  }

  const target = resolve(options.out,);
  try {
    const st = lstatSync(target,);
    if (st.isSymbolicLink()) {
      return { ok: false, error: "refusing to write transcript export to a symlink target", };
    }
  } catch {
    // Missing target is the normal create case.
  }

  try {
    writeFileSync(target, content, "utf8",);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  return { ok: true, data: { written: true, out: target, bytes, }, };
}
