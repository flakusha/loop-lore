// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { readdir, readFile, stat, } from "node:fs/promises";
import { extname, join, } from "node:path";
import { getLogger, } from "../../logger";
import { NotFoundError, } from "../../routes/http-utils/status";
import { jsonParseOr, } from "../../utils";
import type { ComfyUIWorkflow, } from "../providers/comfyui";
import {
  applyNodeOverrides,
  assertPlaceholdersResolved,
  substituteWorkflow,
} from "../workflow-substitutor";
import type { LoadWorkflowOptions, } from "./types";
import { findDeadNodes, isValidWorkflow, } from "./workflow-validation";

/** Workflow metadata parsed from filename */
interface WorkflowMeta {
  /** Workflow name (filename without extension) */
  name: string;
  /** Full file path */
  path: string;
  /** Last modified timestamp for cache invalidation */
  mtime: number;
}

/** Default workflows directory (relative to project root) */
const DEFAULT_WORKFLOWS_DIR = "configs/workflows";

/** */
class WorkflowLoader {
  private workflowsDir: string;
  private cache = new Map<string, { meta: WorkflowMeta; workflow: ComfyUIWorkflow }>();
  private dirMtime = 0;

  /**
   * @param workflowsDir
   */
  constructor(workflowsDir: string = DEFAULT_WORKFLOWS_DIR,) {
    this.workflowsDir = workflowsDir;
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
    this.dirMtime = 0;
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
    const dirPath = this.resolveWorkflowsDir();

    try {
      const fileStat = await stat(dirPath,);
      const currentMtime = fileStat.mtimeMs;

      // Skip reload if the directory and every cached file are unchanged.
      // A directory stat alone misses in-place overwrites of a workflow file.
      if (
        currentMtime <= this.dirMtime &&
        this.cache.size > 0 &&
        !(await this.invalidateStaleEntries())
      ) {
        return;
      }

      this.dirMtime = currentMtime;
    } catch {
      // Directory doesn't exist or can't be stat'd — skip
      return;
    }

    await this.loadFromDisk(dirPath,);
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
          getLogger().warn({ message: "Invalid workflow format, skipping", file: filename, },);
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
  private resolveWorkflowsDir(): string {
    // Resolve relative to project root
    const root = process.cwd();
    return join(root, this.workflowsDir,);
  }
}

/** Singleton workflow loader instance */
let _instance: WorkflowLoader | null = null;

/**
 * Get or create the singleton workflow loader.
 * @param workflowsDir - Optional custom workflows directory
 * @returns {WorkflowLoader}
 */
export function getWorkflowLoader(workflowsDir?: string,): WorkflowLoader {
  if (!_instance) {
    _instance = new WorkflowLoader(workflowsDir,);
  }

  return _instance;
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
