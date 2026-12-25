// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { readdir, readFile, stat, } from "node:fs/promises";
import { extname, isAbsolute, join, } from "node:path";
import { getLogger, } from "../../logger";
import { NotFoundError, } from "../../routes/http-utils/status";
import { jsonParseOr, } from "../../utils";
import { sniffWorkflowFormat, } from "../comfyui-params/ingest";
import type { ComfyUIWorkflow, } from "../providers/comfyui";
import {
  applyNodeOverrides,
  assertPlaceholdersResolved,
  substituteWorkflow,
} from "../workflow-substitutor";
import type { LoadWorkflowOptions, } from "./types";
import { findDeadNodes, isValidWorkflow, } from "./workflow-validation";

import { DEFAULT_WORKFLOWS_DIR, WORKFLOWS_DIR_ENV, } from "../workflow-library/folder";

/** Workflow metadata parsed from filename */
interface WorkflowMeta {
  /** Workflow name (filename without extension) */
  name: string;
  /** Full file path */
  path: string;
  /** Last modified timestamp for cache invalidation */
  mtime: number;
}

/**
 * Loader dirs when none are configured: env operator folder (cwd-relative
 * when relative — see workflow-library/folder.ts), then the shipped
 * corpus via the same anchored constant the seed resolves.
 */
function defaultLoaderDirs(): string[] {
  const fromEnv = process.env[WORKFLOWS_DIR_ENV]?.trim();
  return fromEnv ? [fromEnv, DEFAULT_WORKFLOWS_DIR,] : [DEFAULT_WORKFLOWS_DIR,];
}

/**
 * Explain why a parsed workflow file is not loadable, so an operator who
 * saved an upstream editor graph gets an actionable hint instead of the
 * generic rejection. The loader never converts — UI-format files enter the
 * library through the admin workflow seed, which runs the UI-format ingest.
 * @param parsed - Parsed workflow JSON of unknown shape
 * @returns The warning message for the unloadable workflow
 */
export function describeUnloadableWorkflow(parsed: unknown,): string {
  try {
    if (sniffWorkflowFormat(parsed,) === "ui") {
      return "Workflow is in ComfyUI UI format (nodes array); the loader only runs API-format graphs — re-export from ComfyUI with Export (API), or seed it through the admin workflow library (POST /api/admin/comfyui-workflows/folder/seed), which converts UI-format files";
    }
  } catch {
    // Not recognizably UI format either (ambiguous/unrecognized) — generic message.
  }

  return "Invalid workflow format, skipping";
}

/** */
class WorkflowLoader {
  private workflowsDirs: string[];
  private cache = new Map<string, { meta: WorkflowMeta; workflow: ComfyUIWorkflow }>();
  private dirMtimes = new Map<string, number>();
  private loadedDirsKey = "";

  /**
   * @param workflowsDir - One directory, or several best-first (operator
   *   folder before the shipped corpus; on a name collision the later
   *   directory loaded wins, so the operator folder shadows shipped ids)
   */
  constructor(workflowsDir: string | string[] = defaultLoaderDirs(),) {
    this.workflowsDirs = Array.isArray(workflowsDir,) ? workflowsDir : [workflowsDir,];
  }

  /** The directories this loader scans, best first. */
  workflowDirs(): readonly string[] {
    return this.workflowsDirs;
  }

  /**
   * List all available workflow names.
   *
   * Scans the workflows directory for `.json` files and returns
   * their names (filename without extension).
   * @returns Array of workflow names
   */
  async listWorkflows(): Promise<string[]> {
    await this.ensureLoaded();
    return [...this.cache.keys(),];
  }

  /**
   * Load a workflow by name with optional template substitution.
   * @param options - Workflow name and substitution parameters
   * @returns ComfyUI-ready workflow with placeholders replaced
   * @throws NotFoundError when the named workflow is not loaded
   * @throws {Error} When vars are supplied but a placeholder is unbound
   */
  async loadWorkflow(options: LoadWorkflowOptions,): Promise<ComfyUIWorkflow> {
    await this.ensureLoaded();

    const entry = this.cache.get(options.name,);
    if (!entry) {
      throw new NotFoundError("Workflow", options.name,);
    }

    let workflow = entry.workflow;

    // Apply node-targeted overrides first
    if (options.nodeOverrides && options.nodeOverrides.size > 0) {
      workflow = applyNodeOverrides(workflow, options.nodeOverrides,);
    }

    // Apply template variable substitution. The widened leaf type is the price
    // of a whole-string {{var}} yielding a number; a node's structural keys
    // (class_type, _meta.title) are never placeholders in a real export.
    if (options.vars) {
      // Fail closed before submit: an unbound placeholder would collapse
      // to "" (e.g. attention:"" or a bogus unpinned model name).
      assertPlaceholdersResolved(workflow, options.vars,);
      workflow = substituteWorkflow(workflow, options.vars,) as ComfyUIWorkflow;
    }

    return workflow;
  }

  /**
   * Reload workflows from disk (invalidates cache).
   */
  async reload(): Promise<void> {
    this.cache.clear();
    this.dirMtimes.clear();
    this.loadedDirsKey = "";
    await this.ensureLoaded();
  }

  /**
   * Get raw workflow JSON without substitution (for inspection/debugging).
   * @param name
   */
  async getRawWorkflow(name: string,): Promise<ComfyUIWorkflow | null> {
    await this.ensureLoaded();
    const entry = this.cache.get(name,);
    return entry?.workflow ?? null;
  }

  // ── Internal ──────────────────────────────────────────────

  /** */
  /**
   * @returns {Promise<void>}
   */
  private async ensureLoaded(): Promise<void> {
    const dirs = this.workflowsDirs.map((dir,) => this.resolveWorkflowsDir(dir,));
    const dirsKey = dirs.join("\n",);
    if (dirsKey !== this.loadedDirsKey) {
      this.cache.clear();
      this.dirMtimes.clear();
      this.loadedDirsKey = dirsKey;
    }

    const existing: string[] = [];
    let changed = false;
    for (const dir of dirs) {
      try {
        const fileStat = await stat(dir,);
        existing.push(dir,);
        if (fileStat.mtimeMs > (this.dirMtimes.get(dir,) ?? 0)) { changed = true; }
        this.dirMtimes.set(dir, fileStat.mtimeMs,);
      } catch {
        // Missing directory: skipped, the remaining dirs still load.
      }
    }

    if (existing.length === 0) { return; }

    // Skip reload if every directory and cached file are unchanged. A
    // directory stat alone misses in-place overwrites of a workflow file.
    if (!changed && this.cache.size > 0 && !(await this.invalidateStaleEntries())) {
      return;
    }

    // Load worst-first so the best (operator) directory wins name collisions.
    for (const dir of [...existing,].reverse()) {
      await this.loadFromDisk(dir,);
    }
  }

  /**
   * @param dirPath
   */
  private async loadFromDisk(dirPath: string,): Promise<void> {
    let filenames: string[];
    try {
      filenames = await readdir(dirPath,);
    } catch (error) {
      getLogger().warn({ message: "Failed to read workflows directory", path: dirPath, error: String(error,), },);
      return;
    }

    const jsonFiles: string[] = [];
    for (const name of filenames) {
      if (extname(name,) === ".json") {
        jsonFiles.push(name,);
      }
    }

    for (const filename of jsonFiles) {
      const filePath = join(dirPath, filename,);
      const name = filename.replace(/\.json$/, "",);

      try {
        const content = await readFile(filePath, "utf8",);
        const parsed = jsonParseOr<ComfyUIWorkflow | null>(content, null,);
        if (!parsed) {
          getLogger().warn({ message: "Invalid JSON in workflow file", file: filename, },);
          continue;
        }

        if (!isValidWorkflow(parsed,)) {
          getLogger().warn({ message: describeUnloadableWorkflow(parsed,), file: filename, },);
          continue;
        }

        // Strict ingest: a node nothing links from, that is not a terminal
        // sink, is dead weight in the graph. Reject rather than warn, so a
        // broken export cannot sit in the library looking loadable.
        const deadNodes = findDeadNodes(parsed,);
        if (deadNodes.length > 0) {
          getLogger().warn({
            message: "Workflow has dead nodes, skipping",
            file: filename,
            deadNodes,
          },);

          continue;
        }

        const fileStat = await stat(filePath,);
        this.cache.set(name, {
          meta: { name, path: filePath, mtime: fileStat.mtimeMs, },
          workflow: parsed,
        },);

        getLogger().debug({ message: "Loaded workflow", name, nodes: Object.keys(parsed,).length, },);
      } catch (error) {
        getLogger().warn({
          message: "Failed to load workflow",
          file: filename,
          error: String(error,),
        },);
      }
    }

    getLogger().info({ message: "Workflows loaded", count: this.cache.size, dir: dirPath, },);
  }

  /**
   * Drop cached workflows whose file was edited since it was read.
   * Directory mtime does not change on an in-place overwrite.
   * @returns Whether any entry was invalidated
   */
  private async invalidateStaleEntries(): Promise<boolean> {
    let invalidated = false;
    for (const [name, entry,] of this.cache) {
      try {
        const fileStat = await stat(entry.meta.path,);
        if (fileStat.mtimeMs > entry.meta.mtime) {
          this.cache.delete(name,);
          invalidated = true;
        }
      } catch {
        // Missing/unreadable file: leave cache alone (existing semantics).
      }
    }

    return invalidated;
  }

  /** */
  /**
   * @returns {string}
   */
  private resolveWorkflowsDir(dir: string,): string {
    return isAbsolute(dir,) ? dir : join(process.cwd(), dir,);
  }
}

/** Singleton workflow loader instance */
let _instance: WorkflowLoader | null = null;

/**
 * Get or create the singleton workflow loader.
 * @param workflowsDir - Optional custom workflows directory
 * @returns {WorkflowLoader}
 */
export function getWorkflowLoader(workflowsDir?: string | string[],): WorkflowLoader {
  if (!_instance) {
    _instance = new WorkflowLoader(workflowsDir,);
  }

  return _instance;
}

/**
 * Point the singleton loader at a new set of scan directories (the boot
 * seed and the admin folder pointer call this). A no-op when the loader
 * already scans exactly these dirs, so repeat seeds stay cheap.
 * @param dirs - Directories best-first, as resolveWorkflowDirs returns
 */
export function configureWorkflowLoaderDirs(dirs: string[],): void {
  if (!_instance) {
    getWorkflowLoader(dirs,);
    return;
  }

  const current = _instance.workflowDirs();
  const same = current.length === dirs.length && current.every((dir, i,) => dir === dirs[i]);
  if (!same) {
    _instance = new WorkflowLoader(dirs,);
  }
}

/**
 * Reset the singleton workflow loader (test-only).
 *
 * Mirrors resetHealthCache in admin/provider-health: the singleton binds the
 * first workflowsDir process-wide, so each test file resets before binding
 * its own directory in shared-process runs.
 * @returns {void}
 */
export function resetWorkflowLoaderForTests(): void {
  _instance = null;
}
