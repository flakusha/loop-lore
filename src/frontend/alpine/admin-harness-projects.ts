// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scoped projects section for the Harness tab. Read-only: renders the
 * `GET /api/v1/projects` list payload verbatim (worktrees, rollup and
 * credential-redacted remotes are embedded). The D-3 principal-scope stub
 * (501 NOT_IMPLEMENTED for non-admin principals) is a dedicated
 * "not available for your account yet" empty state, never a generic error.
 * A failure renders inline like the other harness slices.
 */
import { safeResponseJson, } from "../../utils";
import {
  harnessFailure,
  harnessThrownMessage,
  JSON_HEADERS,
  log,
} from "./admin-harness-detail";
import { t, } from "./i18n";

const PROJECTS_URL = "/api/v1/projects";

/** Shape of one worktree in the list payload (mirrors ProjectWorktreeSummary). */
export interface HarnessProjectWorktree {
  ref: string;
  relPath: string;
  branch: string | null;
  shaShort: string | null;
  isMaster: boolean;
  locked: boolean;
  dirtyState: "clean" | "dirty" | "unknown";
  ahead: number | null;
  behind: number | null;
  ownerLane: string | null;
  recentCommits: { sha: string; subject: string; date: string }[];
  diffShortstat: string | null;
  diskBytes?: number | null;
}

/** Shape of one project in the list payload (mirrors ProjectSummary). */
export interface HarnessProject {
  id: string;
  displayName: string;
  root: string;
  freshness: "live" | "cached" | "cache-stale";
  probedAt: string | null;
  rollup: { worktrees: number; dirty: number; unpushedCommits: number; locked: number; lastActivityAt: string | null };
  worktrees: HarnessProjectWorktree[];
  remotes: { name: string; fetchUrl: string | null; pushUrl: string | null }[];
}

/** Slice of tab state owned here. */
export interface HarnessProjectsState {
  harnessProjects: HarnessProject[];
  loadingHarnessProjects: boolean;
  harnessProjectsError: string;
  /** True when the server answered the D-3 501 stub for this account. */
  harnessProjectsUnavailable: boolean;
}

/** The Alpine-facing slice: state plus the loader the panel binds. */
export const harnessProjects = {
  harnessProjects: [] as HarnessProject[],
  loadingHarnessProjects: false,
  harnessProjectsError: "",
  harnessProjectsUnavailable: false,

  /**
   * Fetch and decode the project list; every failure clears stale rows.
   * @returns {Promise<void>}
   */
  async loadHarnessProjects(this: HarnessProjectsState,): Promise<void> {
    this.loadingHarnessProjects = true;
    this.harnessProjectsError = "";
    this.harnessProjectsUnavailable = false;
    try {
      const res = await apiFetch(PROJECTS_URL, JSON_HEADERS,);
      if (res.status === 501) {
        this.harnessProjects = [];
        this.harnessProjectsUnavailable = true;
        return;
      }

      const failure = await harnessFailure(res, "harness.projects.loadFailed",);
      if (failure !== null) {
        this.harnessProjects = [];
        this.harnessProjectsError = failure;
        return;
      }

      const data = await safeResponseJson(res,);
      const projects = (data as { projects?: unknown } | null)?.projects;
      if (!Array.isArray(projects,)) {
        this.harnessProjects = [];
        this.harnessProjectsError = t("harness.errorShape",);
        return;
      }

      this.harnessProjects = projects as HarnessProject[];
    } catch (error) {
      log.warn("Harness projects request failed", { error: String(error,), },);
      this.harnessProjects = [];
      if ((error as { status?: number } | null)?.status === 501) {
        this.harnessProjectsUnavailable = true;
        return;
      }

      this.harnessProjectsError = harnessThrownMessage(error, "harness.projects.loadFailed",);
    } finally {
      this.loadingHarnessProjects = false;
    }
  },
};
