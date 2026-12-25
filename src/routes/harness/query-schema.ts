// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Request schemas for the harness read API.
 *
 * The allowed values come from the shared runtime lists in `src/harness/types`
 * so the boundary can never drift from the vocabulary the exec log records.
 */
import { t, } from "elysia";
import type { HarnessResult, HarnessTaskType, } from "../../harness/types";
import { HARNESS_RESULTS, HARNESS_TASK_TYPES, } from "../../harness/types";
import { HttpStatus, type HttpStatusCode, } from "../http-utils";
import type { SandboxFilesError, } from "./files";

/** Closed union of the task types a run may carry. */
export const taskTypeSchema = t.Union(HARNESS_TASK_TYPES.map((k,) => t.Literal(k,)),);

/** Closed union of the run outcomes. */
export const resultSchema = t.Union(HARNESS_RESULTS.map((k,) => t.Literal(k,)),);

/** The `:runId` path parameter, shared by both run-scoped routes. */
export const runIdParams = t.Object({ runId: t.String({},), },);

/**
 * Narrow a validated query value to the closed `HarnessTaskType` union.
 * @param value - the `?taskType=` query value, already validated by the schema
 * @returns the matching task type, or undefined when it is absent.
 */
export function asTaskType(value: unknown,): HarnessTaskType | undefined {
  if (typeof value !== "string") { return undefined; }
  // The exported list is the source of truth for the union; a second copy here
  // is a membership check that silently rots the day a task type is added.
  return HARNESS_TASK_TYPES.find((k,) => k === value);
}

/**
 * Narrow a validated query value to the closed `HarnessResult` union.
 * @param value - the `?result=` query value, already validated by the schema
 * @returns the matching result, or undefined when it is absent.
 */
export function asResult(value: unknown,): HarnessResult | undefined {
  if (typeof value !== "string") { return undefined; }
  return HARNESS_RESULTS.find((k,) => k === value);
}

/**
 * HTTP status for each listing refusal. `escape` is a bad request (the client
 * asked for something outside the sandbox), missing runs/sandboxes/dirs are
 * not found, and an `io` failure is a server-side problem.
 * @param refusal - the listing refusal.
 * @returns the matching HTTP status.
 */
export function filesErrorStatus(refusal: SandboxFilesError,): HttpStatusCode {
  switch (refusal.kind) {
    case "escape":
      return HttpStatus.BadRequest;
    case "no-run":
    case "no-sandbox":
    case "not-found":
      return HttpStatus.NotFound;
    case "io":
      return HttpStatus.InternalServerError;
  }
}
