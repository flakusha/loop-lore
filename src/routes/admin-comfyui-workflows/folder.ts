// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The workflows-folder pointer endpoints: read/set the operator folder,
 * list folder files the library has not seeded yet, and re-run the seed.
 *
 * Registered BEFORE the list routes in ./index.ts: `folder` would
 * otherwise be captured by `GET /:id`. The folder itself is read-only
 * here — seeding copies graphs into DB rows, never writes back to disk.
 * @module routes/admin-comfyui-workflows/folder
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import fsPromises from "node:fs/promises";
import { extname, join, } from "node:path";
import { deleteConfig, setConfig, } from "../../admin/config";
import type { DB, } from "../../db/schema";
import { sniffWorkflowFormat, } from "../../generation/comfyui-params/ingest";
import {
  BINDINGS_FILE,
  DEFAULT_WORKFLOWS_DIR,
  resolveConfiguredWorkflowsDir,
  resolveWorkflowDirs,
  type SeedOutcome,
  seedWorkflowLibrary,
  validateWorkflowsDir,
  WORKFLOWS_DIR_ENV,
  WORKFLOWS_DIR_KEY,
} from "../../generation/workflow-library";
import { jsonParseOr, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { internalError, jsonResponse, requireUserId, } from "../http-utils";
import { log, workflowGuard, workflowInvalid, } from "./shared";

/** One folder file with no library row yet, and the format the seed will see. */
interface PendingWorkflow {
  id: string;
  file: string;
  dir: string;
  format: "ui" | "api" | "invalid";
}

const FolderBody = t.Object({ dir: t.Union([t.String(), t.Null(),],), },);

/**
 * Folder files (across every effective scan dir) whose id has no row yet.
 * @param database - Kysely handle
 * @param dirs - Effective scan directories, best first
 * @returns {Promise<PendingWorkflow[]>}
 */
export async function pendingWorkflows(
  database: Kysely<DB>,
  dirs: string[],
): Promise<PendingWorkflow[]> {
  const candidates: { id: string; file: string; dir: string }[] = [];
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = await fsPromises.readdir(dir,);
    } catch {
      continue;
    }

    for (const entry of entries.toSorted()) {
      if (extname(entry,) !== ".json" || entry === BINDINGS_FILE) { continue; }
      candidates.push({ id: entry.replace(/\.json$/, "",), file: entry, dir, },);
    }
  }

  // One lookup for every candidate id instead of one query per file per dir.
  const existingIds = new Set<string>(
    candidates.length === 0
      ? []
      : (await database.selectFrom("prompt_templates",).select("id",)
        .where("id", "in", candidates.map((candidate,) => candidate.id),).execute()).map((row,) => row.id),
  );

  const pending: PendingWorkflow[] = [];
  for (const candidate of candidates) {
    if (existingIds.has(candidate.id,)) { continue; }
    let format: PendingWorkflow["format"] = "invalid";
    try {
      const parsed = jsonParseOr<unknown>(
        await fsPromises.readFile(join(candidate.dir, candidate.file,), "utf8",),
        undefined,
      );

      format = sniffWorkflowFormat(parsed,);
    } catch {
      format = "invalid";
    }

    pending.push({ id: candidate.id, file: candidate.file, dir: candidate.dir, format, },);
  }

  return pending;
}

/**
 * The folder-pointer response body shared by read/set/seed.
 * @param database - Kysely handle
 * @param seed - Seed outcome to echo, when this call ran the seed
 * @returns {Promise<Record<string, unknown>>}
 */
/** The seed half of a folder response: the outcome, or why it failed. */
export type FolderSeedResult = { seed: SeedOutcome } | { seed_error: string };

/**
 * Run the seed without letting a failure mask a committed folder write:
 * the system_config write has already landed by the time this runs, so a
 * seed throw becomes a `seed_error` field on the folder state, not a 500.
 * @param database - Kysely handle
 * @returns {Promise<FolderSeedResult>}
 */
export async function runFolderSeed(database: Kysely<DB>,): Promise<FolderSeedResult> {
  try {
    return { seed: await seedWorkflowLibrary(database,), };
  } catch (error) {
    log().error("workflows seed failed after folder write", error instanceof Error ? error : undefined,);
    return { seed_error: "workflows seed failed", };
  }
}

async function folderState(
  database: Kysely<DB>,
  seedResult?: FolderSeedResult,
): Promise<Record<string, unknown>> {
  const configured = await resolveConfiguredWorkflowsDir(database,);
  const dirs = await resolveWorkflowDirs(database,);
  return {
    dir: configured?.dir ?? null,
    source: configured?.source ?? null,
    effective_dirs: dirs,
    default_dir: DEFAULT_WORKFLOWS_DIR,
    pending: await pendingWorkflows(database, dirs,),
    ...(seedResult === undefined ? {} : seedResult),
  };
}

/**
 * @param opts
 * @param opts.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { "comfyui-workflows": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function folderRoutes(opts: { database: Kysely<DB> }, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "admin-comfyui-workflows-folder", },)
      .guard({ beforeHandle: workflowGuard, }, (app,) =>
        app
          // ── Read the folder pointer + unseeded folder files ──────
          .get(
            `${prefix}/admin/comfyui-workflows/folder`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              try {
                return jsonResponse(await folderState(database,),);
              } catch (error) {
                return internalError(log(), "Read workflows folder failed", error,);
              }
            },
            {
              response: { 200: t.Unknown(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, },
            },
          )
          // ── Set (or clear, with null) the operator folder, then seed ──
          .put(
            `${prefix}/admin/comfyui-workflows/folder`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              try {
                const { dir, } = ctx.body;
                // The env override wins over the stored row at resolution
                // time, so a UI write here would be silently shadowed.
                // Refuse both set and clear while it is set.
                const envDir = process.env[WORKFLOWS_DIR_ENV]?.trim();
                if (envDir) {
                  return workflowInvalid([
                    `${WORKFLOWS_DIR_ENV} is set (${envDir}); unset it to change the workflows folder from the UI`,
                  ],);
                }

                if (dir === null) {
                  await deleteConfig(database, WORKFLOWS_DIR_KEY,);
                  log().info("cleared operator workflows folder", { by: userId, },);
                } else {
                  const checked = await validateWorkflowsDir(dir,);
                  if (!checked.ok) { return workflowInvalid([checked.reason,],); }
                  await setConfig(database, WORKFLOWS_DIR_KEY, checked.dir, "ComfyUI operator workflows folder",);
                  log().info("set operator workflows folder", { by: userId, dir: checked.dir, },);
                }

                return jsonResponse(await folderState(database, await runFolderSeed(database,),),);
              } catch (error) {
                return internalError(log(), "Set workflows folder failed", error,);
              }
            },
            {
              body: FolderBody,
              response: {
                200: t.Unknown(),
                400: ErrorResponse,
                401: ErrorResponse,
                403: ErrorResponse,
                422: ErrorResponse,
                500: ErrorResponse,
              },
            },
          )
          // ── Re-run the seed over every effective directory ────────
          .post(
            `${prefix}/admin/comfyui-workflows/folder/seed`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              try {
                return jsonResponse(await folderState(database, await runFolderSeed(database,),),);
              } catch (error) {
                return internalError(log(), "Seed workflows folder failed", error,);
              }
            },
            {
              response: { 200: t.Unknown(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, },
            },
          ),)
  );
}
