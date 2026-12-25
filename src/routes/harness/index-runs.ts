// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness exec-log read API: runs list/detail, sandbox file listing/read,
 * and run stats. Split out of `index.ts` for the file-size gate; handlers
 * are moved verbatim and the sub-plugin self-guards with `admin.system`,
 * like the sibling harness sub-plugins.
 *
 * Runs/stats/files endpoints are admin-only: the log carries branch names,
 * error text and process ids, so it is not public data. The log itself is
 * append-only from inside the process (`harness/exec-log.ts`), never by
 * HTTP.
 */
import { Elysia, t, } from "elysia";
import {
  HarnessRunDetailSchema,
  HarnessRunsResponse,
  HarnessSandboxFileReadSchema,
  HarnessSandboxFilesSchema,
  HarnessStatsSchema,
} from "../../frontend/alpine/admin-harness-schema";
import { getRun, listRuns, stats, } from "../../harness/query";
import { toDetail, toSummary, } from "../../harness/types";
import { requirePermission, } from "../../middleware/permissions";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { fileReadErrorCode, fileReadErrorStatus, harnessRunFile, } from "./file-read";
import { harnessRunFiles, } from "./files";
import {
  asResult,
  asTaskType,
  filesErrorStatus,
  resultSchema,
  runIdParams,
  taskTypeSchema,
} from "./query-schema";

/**
 * Build the harness runs sub-plugin.
 * @param prefix - mount prefix, matching the parent plugin.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessRunRoutes(prefix = "/api/v1",) {
  const guard = requirePermission("admin.system",);
  // The 200 bodies are the schemas the web client already decodes with, imported
  // from there so the declared output and the `parseOr` input cannot drift. That
  // module is a leaf (it imports nothing but typebox), so this edge cannot cycle
  // back into the server.
  const denied = { 403: ErrorResponse, } as const;
  return new Elysia({ name: "harness-runs", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .get(`${prefix}/harness/runs`, async (ctx,) => {
          const q = ctx.query as Record<string, string | undefined>;
          const limit = parseIntOr(q.limit ?? "", Number.NaN,);
          const model = q.model;
          const profile = q.profile;
          const turnId = q.turnId;
          const items = await listRuns(
            {
              taskType: asTaskType(q.taskType,),
              result: asResult(q.result,),
              ...(model !== undefined && model !== "" ? { model, } : {}),
              ...(profile !== undefined && profile !== "" ? { profile, } : {}),
              ...(turnId !== undefined && turnId !== "" ? { turnId, } : {}),
            },
            Number.isFinite(limit,) ? limit : undefined,
          );

          return jsonResponse({ items: items.map(toSummary,), },);
        }, {
          query: t.Object({
            limit: t.Optional(t.String({},),),
            taskType: t.Optional(taskTypeSchema,),
            result: t.Optional(resultSchema,),
            model: t.Optional(t.String({ minLength: 1, },),),
            profile: t.Optional(t.String({ minLength: 1, },),),
            turnId: t.Optional(t.String({ minLength: 1, },),),
          },),
          response: { 200: HarnessRunsResponse, ...denied, 422: ErrorResponse, },
        },)
        .get(`${prefix}/harness/runs/:runId`, async (ctx,) => {
          const { runId, } = ctx.params as { runId: string };
          const record = await getRun(runId,);
          if (record === null) {
            return jsonError({
              message: `Harness run "${runId}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          return jsonResponse(toDetail(record,),);
        }, {
          params: runIdParams,
          response: { 200: HarnessRunDetailSchema, ...denied, 422: ErrorResponse, },
        },)
        .get(`${prefix}/harness/runs/:runId/files`, async (ctx,) => {
          const { runId, } = ctx.params as { runId: string };
          const q = ctx.query as Record<string, string | undefined>;
          const listed = await harnessRunFiles({
            runId,
            relPath: q.path ?? "",
            // The server runs from the repo root; worktree sandboxes live under
            // `tree/<branch>` relative to it (giwt layout).
            repoRoot: process.cwd(),
            getRun,
          },);

          if ("kind" in listed) {
            return jsonError({
              message: `Sandbox listing refused (${listed.kind})`,
              status: filesErrorStatus(listed,),
              code: listed.kind === "escape"
                ? ErrorCode.BadRequest
                : listed.kind === "io"
                ? ErrorCode.ServerError
                : ErrorCode.NotFound,
            },);
          }

          return jsonResponse(listed,);
        }, {
          params: runIdParams,
          query: t.Object({ path: t.Optional(t.String({},),), },),
          response: { 200: HarnessSandboxFilesSchema, ...denied, 422: ErrorResponse, },
        },)
        .get(`${prefix}/harness/runs/:runId/file`, async (ctx,) => {
          const { runId, } = ctx.params as { runId: string };
          const q = ctx.query as Record<string, string | undefined>;
          const read = await harnessRunFile({
            runId,
            relPath: q.path ?? "",
            // Same cwd contract as the listing above.
            repoRoot: process.cwd(),
            getRun,
          },);

          if ("kind" in read) {
            return jsonError({
              message: `Sandbox file read refused (${read.kind})`,
              status: fileReadErrorStatus(read,),
              code: fileReadErrorCode(read,),
            },);
          }

          return jsonResponse(read,);
        }, {
          params: runIdParams,
          query: t.Object({ path: t.String({ minLength: 1, },), },),
          response: { 200: HarnessSandboxFileReadSchema, ...denied, 422: ErrorResponse, },
        },)
        .get(`${prefix}/harness/stats`, async () => jsonResponse(await stats(),), {
          response: { 200: HarnessStatsSchema, ...denied, },
        },),);
}
