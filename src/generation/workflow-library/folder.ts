// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Operator-configurable ComfyUI workflows folder (the "folder pointer").
 * Resolution: explicit arg > LOOP_LORE_COMFYUI_WORKFLOWS_DIR env >
 * `comfyui.workflows_dir` system_config row > shipped configs/workflows.
 * Operator folder scans FIRST (its ids win insert-if-absent). A configured
 * folder that is missing/not-a-directory warns and falls back; resolution
 * never throws (boot invariant).
 * @module workflow-library/folder
 */
import type { Kysely, } from "kysely";
import fsPromises from "node:fs/promises";
import { parse, resolve, } from "node:path";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";

/** system_config key holding the operator workflows folder. */
export const WORKFLOWS_DIR_KEY = "comfyui.workflows_dir";
/** Env override; wins over the system_config row. */
export const WORKFLOWS_DIR_ENV = "LOOP_LORE_COMFYUI_WORKFLOWS_DIR";
/**
 * Shipped corpus directory, anchored to this file — never cwd-relative,
 * so the seed and loader find it whatever directory the server was
 * launched from (precedent: workflow-selection.ts getWorkflowDefaults).
 */
export const DEFAULT_WORKFLOWS_DIR = resolve(import.meta.dir, "../../../configs/workflows",);
/** Where a configured operator folder came from. */
export type WorkflowsDirSource = "env" | "system_config";
/** A configured operator folder plus its provenance. */
export interface ConfiguredWorkflowsDir {
  dir: string;
  source: WorkflowsDirSource;
}

function log() {
  return getLogger().child({ module: "workflow-library-folder", },);
}

async function isDirectory(path: string,): Promise<boolean> {
  const info = await fsPromises.stat(path,).catch(() => undefined);
  return info?.isDirectory() ?? false;
}

/**
 * The operator folder from env or system_config, or null when unset.
 * Never throws: a missing table or row degrades to "unset".
 *
 * Relative env/setting values resolve against the process cwd by design
 * (the operator launches the server from the project root). Values
 * stored through the admin PUT are already absolutized by
 * validateWorkflowsDir, and the shipped default is anchored above.
 * @param database - Kysely handle; omit to consult env only
 * @param env - Environment snapshot (injectable for tests)
 * @returns {Promise<ConfiguredWorkflowsDir | null>}
 */
export async function resolveConfiguredWorkflowsDir(
  database?: Kysely<DB>,
  env: Record<string, string | undefined> = process.env,
): Promise<ConfiguredWorkflowsDir | null> {
  const fromEnv = env[WORKFLOWS_DIR_ENV]?.trim();
  if (fromEnv) { return { dir: resolve(fromEnv,), source: "env", }; }
  if (!database) { return null; }
  try {
    const row = await database.selectFrom("system_config",).select("value",)
      .where("key", "=", WORKFLOWS_DIR_KEY,).executeTakeFirst();

    const value = row?.value?.trim();
    return value ? { dir: resolve(value,), source: "system_config", } : null;
  } catch (error) {
    log().warn("ignoring unreadable workflows-dir setting", { reason: String(error,), },);
    return null;
  }
}

/**
 * Directories to scan, best first: usable operator folder, then shipped
 * default. Configured-but-unusable warns and is dropped (fallback).
 * @param database - Kysely handle; omit to consult env only
 * @param opts - Explicit single directory and env snapshot
 * @returns {Promise<string[]>}
 */
export async function resolveWorkflowDirs(
  database?: Kysely<DB>,
  opts: { explicit?: string; env?: Record<string, string | undefined> } = {},
): Promise<string[]> {
  if (opts.explicit !== undefined) { return [opts.explicit,]; }
  const dirs: string[] = [];
  const configured = await resolveConfiguredWorkflowsDir(database, opts.env,);
  if (configured) {
    if (await isDirectory(configured.dir,)) {
      dirs.push(configured.dir,);
    } else {
      log().warn("configured workflows folder is not a usable directory; falling back to the shipped corpus", {
        dir: configured.dir,
        source: configured.source,
      },);
    }
  }

  const fallback = resolve(DEFAULT_WORKFLOWS_DIR,);
  if (!dirs.includes(fallback,)) { dirs.push(fallback,); }
  return dirs;
}

/**
 * Validate an operator-supplied folder for storage: non-empty, existing
 * directory, not the filesystem root. Relative paths resolve vs cwd;
 * `..` segments are normalised by `resolve`.
 * @param value - Untrusted folder value
 * @returns {Promise<{ ok: true; dir: string } | { ok: false; reason: string }>}
 */
export async function validateWorkflowsDir(
  value: unknown,
): Promise<{ ok: true; dir: string } | { ok: false; reason: string }> {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, reason: "workflows folder must be a non-empty path", };
  }

  if (value.includes("\0",)) { return { ok: false, reason: "workflows folder contains a NUL byte", }; }
  const dir = resolve(value.trim(),);
  if (dir === parse(dir,).root) {
    return { ok: false, reason: "refusing the filesystem root as a workflows folder", };
  }

  const info = await fsPromises.stat(dir,).catch(() => undefined);
  if (!info) { return { ok: false, reason: `workflows folder does not exist: ${dir}`, }; }
  if (!info.isDirectory()) { return { ok: false, reason: `workflows folder is not a directory: ${dir}`, }; }
  return { ok: true, dir, };
}
