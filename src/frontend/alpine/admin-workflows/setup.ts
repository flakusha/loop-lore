// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Folder-pointer half of the workflow library tab: read/set the operator
 * workflows folder and re-run the seed. The server validates the folder
 * (exists, is a directory) and seeds inside the same request, so saving
 * here is the whole operator flow — no restart, no file editing.
 */
import { safeResponseJson, } from "../../../utils";
import { jsonBody, } from "../json";
import { parseOr, } from "../validation";
import { WorkflowFolderResponseSchema, } from "./schema";
import { log, workflowErrors, WORKFLOWS_PATH, } from "./shared";
import type { AdminWorkflows, WorkflowFolder, } from "./types";

/** Fallback used when the folder body does not match the schema. */
const EMPTY_FOLDER: WorkflowFolder = { dir: null, source: null, effective_dirs: [], default_dir: "", pending: [], };

/** Apply a folder-state response to the tab state. */
function applyFolder(state: AdminWorkflows, data: WorkflowFolder,): void {
  state.workflowFolder = data;
  state.workflowFolderDir = data.dir ?? "";
  state.pendingWorkflows = data.pending;
  state.seedSkippedWorkflows = data.seed?.skipped ?? [];
  state.workflowSeedError = data.seed_error ?? "";
}

export const workflowSetupState: Partial<AdminWorkflows> & ThisType<AdminWorkflows> = {
  // ── Folder pointer state ────────────────────────────
  workflowFolder: EMPTY_FOLDER,
  workflowFolderDir: "",
  workflowFolderErrors: [],
  savingWorkflowFolder: false,
  seedingWorkflows: false,
  pendingWorkflows: [],
  seedSkippedWorkflows: [],
  workflowSeedError: "",

  /**
   * @returns {Promise<void>}
   */
  async loadWorkflowFolder() {
    try {
      const res = await apiFetch(`${WORKFLOWS_PATH}/folder`, {
        headers: { Accept: "application/json", },
      },);

      if (!res.ok) {
        this.workflowFolderErrors = await workflowErrors(res, "Could not load the workflows folder",);
        return;
      }

      const data = parseOr(WorkflowFolderResponseSchema, await safeResponseJson(res,), EMPTY_FOLDER, () => {
        showToast("error", "Unexpected workflows-folder shape — see the console for the mismatch",);
      },);

      applyFolder(this, data,);
    } catch {
      log.warn("Network error loading workflows folder",);
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async saveWorkflowFolder() {
    this.savingWorkflowFolder = true;
    this.workflowFolderErrors = [];
    try {
      const dir = this.workflowFolderDir.trim();
      const res = await apiFetch(`${WORKFLOWS_PATH}/folder`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ dir: dir === "" ? null : dir, },),
      },);

      if (!res.ok) {
        this.workflowFolderErrors = await workflowErrors(res, "Folder rejected",);
        return;
      }

      const data = parseOr(WorkflowFolderResponseSchema, await safeResponseJson(res,), EMPTY_FOLDER, () => {
        showToast("error", "Unexpected workflows-folder shape — see the console for the mismatch",);
      },);

      applyFolder(this, data,);
      showToast("success", dir === "" ? "Workflows folder cleared" : "Workflows folder saved and seeded",);
      await this.loadWorkflows();
    } catch {
      this.workflowFolderErrors = ["Network error saving workflows folder",];
    } finally {
      this.savingWorkflowFolder = false;
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async seedWorkflowsNow() {
    this.seedingWorkflows = true;
    this.workflowFolderErrors = [];
    try {
      const res = await apiFetch(`${WORKFLOWS_PATH}/folder/seed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: "{}",
      },);

      if (!res.ok) {
        this.workflowFolderErrors = await workflowErrors(res, "Seed failed",);
        return;
      }

      const data = parseOr(WorkflowFolderResponseSchema, await safeResponseJson(res,), EMPTY_FOLDER, () => {
        showToast("error", "Unexpected workflows-folder shape — see the console for the mismatch",);
      },);

      applyFolder(this, data,);
      showToast("success", "Workflow seed re-run",);
      await this.loadWorkflows();
    } catch {
      this.workflowFolderErrors = ["Network error re-running the seed",];
    } finally {
      this.seedingWorkflows = false;
    }
  },
};
