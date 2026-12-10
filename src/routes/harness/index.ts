// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness exec-log read API + admin harness settings read/write.
 *
 * Runs/stats/files endpoints are admin-only: the log carries branch names,
 * error text and process ids, so it is not public data. The log itself is
 * append-only from inside the process (`harness/exec-log.ts`), never by
 * HTTP. `/harness/settings` is the admin settings surface — read side is
 * the store view; the write side persists the enable flag and per-profile
 * ToS greyzone acknowledgements through the existing config save path
 * (`saveHarnessAdminSettings` → `system_config`, round-tripped through
 * `validateAcpProfiles`).
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  HarnessProfileCrudBody,
  type HarnessProfileCrudBodyView,
} from "../../frontend/alpine/admin-harness-profile-schema";
import {
  HarnessRunDetailSchema,
  HarnessRunsResponse,
  HarnessSandboxFilesSchema,
  HarnessSettingsResponse,
  HarnessStatsSchema,
} from "../../frontend/alpine/admin-harness-schema";
import { getRun, listRuns, stats, } from "../../harness/query";
import type { HarnessResult, HarnessTaskType, } from "../../harness/types";
import { HARNESS_RESULTS, HARNESS_TASK_TYPES, toDetail, toSummary, } from "../../harness/types";
import { saveHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { type HarnessProfileCrudInput, saveHarnessProfile, } from "../../integrations/harness/profile-crud";
import { saveRepoAccessSettings, } from "../../integrations/harness/repo-access";
import { getChildLogger, } from "../../logger";
import { requirePermission, } from "../../middleware/permissions";
import { asError, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, type HttpStatusCode, jsonError, jsonResponse, } from "../http-utils";
import { harnessRunFiles, type SandboxFilesError, } from "./files";
import { resultSchema, runIdParams, taskTypeSchema, } from "./query-schema";
import { reportRoutes, } from "./reports";
import { settingsWithAvailability, unknownFlavor, } from "./settings-view";

/**
 * Narrow a validated query value to the closed `HarnessTaskType` union.
 * @param value - the `?taskType=` query value, already validated by the schema
 * @returns the matching task type, or undefined when it is absent.
 */
function asTaskType(value: unknown,): HarnessTaskType | undefined {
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
function asResult(value: unknown,): HarnessResult | undefined {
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
function filesErrorStatus(refusal: SandboxFilesError,): HttpStatusCode {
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

/**
 * Build the harness route plugin.
 * @param opts - injected database handle (the settings write path persists
 *   through `system_config`, like every other admin surface plugin).
 * @param prefix - Mount prefix. Admin-gated like the rest of the admin
 *   surface, so the default is the versioned root.
 * @returns The Elysia plugin, ready for `.use()`.
 */
/**
 * Run one admin profile CRUD action and return the refreshed settings view.
 * @param database - database handle
 * @param input - the CRUD action, already decode-checked by the route schema
 * @returns the refreshed settings view, or a 400 envelope naming the refusal.
 */
async function profileCrudResponse(database: Kysely<DB>, input: HarnessProfileCrudInput,): Promise<Response> {
  try {
    await saveHarnessProfile(database, input,);
    return jsonResponse(await settingsWithAvailability(false,),);
  } catch (error) {
    // Save validates before writing: credential shape, draft activation,
    // duplicate/unknown name and invalid profile fields all leave no row.
    return jsonError({
      message: String(error,),
      status: HttpStatus.BadRequest,
      code: ErrorCode.BadRequest,
    },);
  }
}

/** Params schema shared by the per-profile CRUD endpoints. */
const profileNameParams = t.Object({ name: t.String({ minLength: 1, },), },);

export function harnessRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api/v1",) {
  const guard = requirePermission("admin.system",);
  // The 200 bodies are the schemas the web client already decodes with, imported
  // from there so the declared output and the `parseOr` input cannot drift. That
  // module is a leaf (it imports nothing but typebox), so this edge cannot cycle
  // back into the server.
  const denied = { 403: ErrorResponse, } as const;
  return new Elysia({ name: "harness", },)
    .use(reportRoutes({ database, }, prefix,),)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .get(`${prefix}/harness/runs`, async (ctx,) => {
          const q = ctx.query as Record<string, string | undefined>;
          const limit = parseIntOr(q.limit ?? "", Number.NaN,);
          const turnId = q.turnId;
          const items = await listRuns(
            {
              taskType: asTaskType(q.taskType,),
              result: asResult(q.result,),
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
            turnId: t.Optional(t.String({ minLength: 1, },),),
          },),
          response: { 200: HarnessRunsResponse, ...denied, },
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
          response: { 200: HarnessRunDetailSchema, ...denied, },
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
              message: `Sandbox listing refused (${listed.kind},)`,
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
          response: { 200: HarnessSandboxFilesSchema, ...denied, },
        },)
        .get(`${prefix}/harness/stats`, async () => jsonResponse(await stats(),), {
          response: { 200: HarnessStatsSchema, ...denied, },
        },)
        .get(`${prefix}/harness/settings`, async (ctx,) => {
          const q = ctx.query as Record<string, string | undefined>;

          try {
            return jsonResponse(await settingsWithAvailability(q.refresh === "1",),);
          } catch (error) {
            // A configured profile whose `harness` flavor the provider-ToS
            // matrix does not know is a SERVER-side config defect: the config
            // validator only checks flavors while `harness.acp.enabled` is
            // true, so a typo'd flavor in a disabled config survives to the
            // decoration step. The throw used to escape the handler and
            // answer a plain-text 500; it now answers the error envelope and
            // names only the offending flavor. The real cause is logged.
            getChildLogger("routes.harness",)?.error("Harness settings read failed", asError(error,),);
            const flavor = unknownFlavor();

            return jsonError({
              message: flavor === undefined
                ? "Harness settings could not be read"
                : `Harness profile flavor "${flavor}" is not a known provider flavor`,
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }
        }, {
          query: t.Object({ refresh: t.Optional(t.String({},),), },),
          // The 500 is declared because the handler can answer it: an
          // unknown provider flavor is a server-side config defect. The
          // generated OpenAPI spec reads this map, so an undeclared 500
          // would ship a spec that under-documents the endpoint.
          response: { 200: HarnessSettingsResponse, ...denied, 500: ErrorResponse, },
        },)
        .put(`${prefix}/harness/settings`, async (ctx,) => {
          const body = ctx.body as {
            enabled?: boolean;
            acknowledgements?: Record<string, boolean>;
            repoAccessEnabled?: boolean;
          };

          try {
            await saveHarnessAdminSettings(database, {
              enabled: body.enabled,
              acknowledgements: body.acknowledgements,
            },);

            // RSI repo-access tier (DANGEROUS, default off): persisted
            // through its own system_config row + override store. Only this
            // admin-gated endpoint flips it — nothing auto-enables it.
            await saveRepoAccessSettings(database, {
              enabled: body.repoAccessEnabled,
            },);

            return jsonResponse(await settingsWithAvailability(false,),);
          } catch (error) {
            // The save path validates before persisting (unknown profile,
            // non-boolean ack, non-serializable value) — a rejected patch is
            // a client error and nothing was written.
            return jsonError({
              message: String(error,),
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }
        }, {
          body: t.Object({
            enabled: t.Optional(t.Boolean({},),),
            acknowledgements: t.Optional(t.Record(t.String(), t.Boolean(),),),
            repoAccessEnabled: t.Optional(t.Boolean({},),),
          },),
          response: { 200: HarnessSettingsResponse, ...denied, },
        },)
        .post(`${prefix}/harness/settings/profiles`, async (ctx,) => {
          const body = ctx.body as HarnessProfileCrudBodyView;
          // The schema narrows wire values and `validateAcpProfiles` re-checks
          // flavors and tier keys before any write; no new trust is introduced.
          return await profileCrudResponse(database, {
            ...body as unknown as HarnessProfileCrudInput,
            action: "add",
          },);
        }, {
          body: HarnessProfileCrudBody,
          response: { 200: HarnessSettingsResponse, ...denied, 400: ErrorResponse, },
        },)
        .put(`${prefix}/harness/settings/profiles/:name`, async (ctx,) => {
          const { name, } = ctx.params as { name: string };
          const body = ctx.body as HarnessProfileCrudBodyView;
          return await profileCrudResponse(database, {
            ...body as unknown as HarnessProfileCrudInput,
            action: "edit",
            name,
          },);
        }, {
          params: profileNameParams,
          body: HarnessProfileCrudBody,
          response: { 200: HarnessSettingsResponse, ...denied, 400: ErrorResponse, },
        },)
        .delete(`${prefix}/harness/settings/profiles/:name`, async (ctx,) => {
          const { name, } = ctx.params as { name: string };
          return await profileCrudResponse(database, { action: "delete", name, },);
        }, {
          params: profileNameParams,
          response: { 200: HarnessSettingsResponse, ...denied, 400: ErrorResponse, },
        },),);
}
