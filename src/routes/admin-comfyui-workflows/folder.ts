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
import { readdir, readFile, } from "node:fs/promises";
import { extname, join, } from "node:path";
import { deleteConfig, setConfig, } from "../../admin/config";
import type { DB, } from "../../db/schema";
import { sniffWorkflowFormat, } from "../../generation/comfyui-params/ingest";
import {
  BINDINGS_FILE,
  DEFAULT_WORKFLOWS_DIR,
  resolveConfiguredWorkflowsDir,
  resolveWorkflowDirs,
  seedWorkflowLibrary,
  validateWorkflowsDir,
  WORKFLOWS_DIR_KEY,
} from "../../generation/workflow-library";
import { jsonParseOr, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, requireUserId, } from "../http-utils";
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
async function pendingWorkflows(database: Kysely<DB>, dirs: string[],): Promise<PendingWorkflow[]> {
  const pending: PendingWorkflow[] = [];
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = await readdir(dir,);
    } catch {
      continue;
    }

    for (const entry of entries.toSorted()) {
      if (extname(entry,) !== ".json" || entry === BINDINGS_FILE) { continue; }
      const id = entry.replace(/\.json$/, "",);
      const existing = await database.selectFrom("prompt_templates",).select("id",)
        .where("id", "=", id,).executeTakeFirst();

      if (existing) { continue; }
      let format: PendingWorkflow["format"] = "invalid";
      try {
        const parsed = jsonParseOr<unknown>(await readFile(join(dir, entry,), "utf8",), undefined,);
        format = sniffWorkflowFormat(parsed,);
      } catch {
        format = "invalid";
      }

      pending.push({ id, file: entry, dir, format, },);
    }
  }

  return pending;
}

/**
 * The folder-pointer response body shared by read/set/seed.
 * @param database - Kysely handle
 * @param seed - Seed outcome to echo, when this call ran the seed
 * @returns {Promise<Record<string, unknown>>}
 */
async function folderState(
  database: Kysely<DB>,
  seed?: Awaited<ReturnType<typeof seedWorkflowLibrary>>,
): Promise<Record<string, unknown>> {
  const configured = await resolveConfiguredWorkflowsDir(database,);
  const dirs = await resolveWorkflowDirs(database,);
  return {
    dir: configured?.dir ?? null,
    source: configured?.source ?? null,
    effective_dirs: dirs,
    default_dir: DEFAULT_WORKFLOWS_DIR,
    pending: await pendingWorkflows(database, dirs,),
    ...(seed === undefined ? {} : { seed, }),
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
              return jsonResponse(await folderState(database,),);
            },
            { response: { 200: t.Unknown(), 401: ErrorResponse, 403: ErrorResponse, }, },
          )
          // ── Set (or clear, with null) the operator folder, then seed ──
          .put(
            `${prefix}/admin/comfyui-workflows/folder`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              const { dir, } = ctx.body;
              if (dir === null) {
                await deleteConfig(database, WORKFLOWS_DIR_KEY,);
                log().info("cleared operator workflows folder", { by: userId, },);
              } else {
                const checked = await validateWorkflowsDir(dir,);
                if (!checked.ok) { return workflowInvalid([checked.reason,],); }
                await setConfig(database, WORKFLOWS_DIR_KEY, checked.dir, "ComfyUI operator workflows folder",);
                log().info("set operator workflows folder", { by: userId, dir: checked.dir, },);
              }

              const outcome = await seedWorkflowLibrary(database,);
              return jsonResponse(await folderState(database, outcome,),);
            },
            {
              body: FolderBody,
              response: {
                200: t.Unknown(),
                400: ErrorResponse,
                401: ErrorResponse,
                403: ErrorResponse,
              },
            },
          )
          // ── Re-run the seed over every effective directory ────────
          .post(
            `${prefix}/admin/comfyui-workflows/folder/seed`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              const outcome = await seedWorkflowLibrary(database,);
              return jsonResponse(await folderState(database, outcome,),);
            },
            { response: { 200: t.Unknown(), 401: ErrorResponse, 403: ErrorResponse, }, },
          ),)
  );
}
