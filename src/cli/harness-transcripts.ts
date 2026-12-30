// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * External transcript wrappers behind `lolo harness transcripts`. All call
 * existing admin-gated `/api/v1/harness/transcripts*` routes; import is the
 * only mutation and its `--yes` gate lives in bin/lolo.ts.
 */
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
