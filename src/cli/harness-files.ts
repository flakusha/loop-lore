// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only harness sandbox file wrappers behind `lolo harness files|file`.
 * Both call existing `/api/v1/harness/runs/:runId/files|file` routes.
 */
import { call, type HarnessOptions, } from "./harness-client";
import type { HeadlessResult, } from "./headless";

export interface HarnessRunFileOptions extends HarnessOptions {
  runId: string;
  path?: string;
}

function query(path: string | undefined,): string {
  return path === undefined || path === "" ? "" : `?path=${encodeURIComponent(path,)}`;
}

export function harnessRunFiles(options: HarnessRunFileOptions,): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/runs/${encodeURIComponent(options.runId,)}/files${query(options.path,)}`,
    options,
  );
}

export function harnessRunFile(
  options: HarnessRunFileOptions & { path: string },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/runs/${encodeURIComponent(options.runId,)}/file${query(options.path,)}`,
    options,
  );
}
