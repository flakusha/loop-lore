// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scoped projects for the overlay: the projects `GET /api/v1/projects`
 * returns, with their embedded worktrees, rollup and credential-redacted
 * remotes. The HTTP call lives in ./api; this pane only lists — no writes
 * and no second screen. The D-3 principal-scope stub (501) renders as a
 * dedicated "not available for your account yet" state.
 */
import { escapeMarkup, } from "../markup";
import { type InstanceProjectListEntry, loadProjectInstances, loadProjects, type ProjectSummary, } from "./api";

/** Cap free-text fields so one long subject cannot flood the frame. */
const MAX_TEXT = 48;

/** Trim whitespace runs and cap one free-text field for the compact rows. */
function short(text: string,): string {
  const flat = text.replace(/\s+/g, " ",).trim();
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1,)}…` : flat;
}

/**
 * Format one project header: display name, freshness tier and the rollup
 * counts the server computed (worktrees/dirty/unpushed/locked, last
 * activity when probed). The legacy-layout `root` is omitted here: in
 * that layout it is the parent of the master checkout, not the project
 * directory, so worktree relPaths carry the placement instead.
 * @param project - one project summary from the list payload
 * @returns blessed markup for the project header line
 */
export function formatProjectLine(project: ProjectSummary,): string {
  const activity = project.rollup.lastActivityAt === null
    ? ""
    : `  active ${escapeMarkup(short(project.rollup.lastActivityAt,),)}`;

  return `{cyan-fg}${escapeMarkup(short(project.displayName,),)}{/cyan-fg}  [${
    escapeMarkup(project.freshness,)
  }]  ${project.rollup.worktrees} wt  ${project.rollup.dirty} dirty  ${project.rollup.unpushedCommits} unpushed  ${project.rollup.locked} locked${activity}`;
}

/**
 * Format one worktree row: branch/ref, dirty state, ahead/behind, owner
 * lane, diff shortstat and the latest commit subject, as probed.
 * @param worktree - one worktree summary from the project payload
 * @returns blessed markup for the worktree line
 */
export function formatWorktreeLine(worktree: ProjectSummary["worktrees"][number],): string {
  const aheadBehind = worktree.ahead === null || worktree.behind === null
    ? ""
    : `  +${worktree.ahead}/-${worktree.behind}`;

  const lane = worktree.ownerLane === null ? "" : `  lane ${escapeMarkup(short(worktree.ownerLane,),)}`;
  const diff = worktree.diffShortstat === null ? "" : `  ${escapeMarkup(short(worktree.diffShortstat,),)}`;
  const latest = worktree.recentCommits[0];
  const commit = latest === undefined ? "" : `  ${escapeMarkup(short(latest.subject,),)}`;
  const branch = worktree.branch ?? worktree.ref;
  return `  ${escapeMarkup(short(branch,),)} (${escapeMarkup(short(worktree.relPath,),)})  ${
    escapeMarkup(worktree.dirtyState,)
  }${aheadBehind}${lane}${diff}${commit}`;
}

/** Format one remote line; URLs arrive credential-redacted from the server. */
export function formatRemoteLine(remote: ProjectSummary["remotes"][number],): string {
  const url = remote.fetchUrl ?? remote.pushUrl ?? "";
  return `  remote ${escapeMarkup(short(remote.name,),)} ${escapeMarkup(short(url,),)}`;
}

/**
 * Format one enrolment row: instance id, caps (muted `none` when empty),
 * last heartbeat and a stale tag only when the server flagged it stale.
 * @param instance - one enrolled-instance entry from the instances payload
 * @returns blessed markup for the instance line
 */
export function formatInstanceLine(instance: InstanceProjectListEntry,): string {
  const caps = instance.caps.length === 0
    ? "{gray-fg}none{/gray-fg}"
    : `[${instance.caps.map((cap,) => escapeMarkup(short(cap,),)).join(", ",)}]`;

  const stale = instance.stale ? "  {yellow-fg}stale{/yellow-fg}" : "";
  return `  ${escapeMarkup(short(instance.instanceId,),)}  ${caps}  ${
    escapeMarkup(short(instance.lastHeartbeatAt,),)
  }${stale}`;
}

/** Per-project instances section state; a failure never breaks the list. */
type InstanceSection =
  | { state: "loading" }
  | { state: "error"; error: string }
  | { state: "loaded"; instances: InstanceProjectListEntry[] };

/**
 * Render one instances section: loading, error, empty or one row per
 * enrolment.
 * @param section - the section state, or undefined before it loads
 * @returns blessed markup lines for the section body
 */
function formatInstanceSection(section: InstanceSection | undefined,): string[] {
  if (section === undefined || section.state === "loading") {
    return ["  {gray-fg}loading instances…{/gray-fg}",];
  }

  if (section.state === "error") {
    return [`  {red-fg}instances unavailable: ${escapeMarkup(short(section.error,),)}{/red-fg}`,];
  }

  if (section.instances.length === 0) {
    return ["  {gray-fg}no instances enrolled{/gray-fg}",];
  }

  return section.instances.map((instance,) => formatInstanceLine(instance,));
}

/** Observation only: no writes, no spawn or sync actions. */
export class HarnessProjects {
  private items: ProjectSummary[] = [];
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  /** True when the server answered the D-3 501 stub for this account. */
  private unavailable = false;
  /** Enrolment sections keyed by project id, fetched alongside the list. */
  private instances = new Map<string, InstanceSection>();

  /** @returns the loaded projects, in list order */
  getItems(): ProjectSummary[] {
    return this.items;
  }

  /** @returns true when at least one project is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /** @returns true when the D-3 501 stub answered (non-admin principal) */
  isUnavailable(): boolean {
    return this.unavailable;
  }

  /**
   * Load the project list.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadProjects(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.instances.clear();
      this.unavailable = result.status === 501;
      this.error = this.unavailable ? null : result.error;
      return;
    }

    this.error = null;
    this.unavailable = false;
    // A malformed wire body must not leave the list undefined.
    this.items = Array.isArray(result.data.projects,) ? result.data.projects : [];
    await this.loadInstances(sessionToken,);
  }

  /**
   * Fetch enrolments for every listed project. The pane has no cursor or
   * selection (see handleInput), so instances render per project in the
   * list and refetch whenever the project list reloads. A failure lands
   * on the section of that project only.
   * @param sessionToken - admin session token
   */
  private async loadInstances(sessionToken: string | undefined,): Promise<void> {
    this.instances = new Map(this.items.map((project,) => [project.id, { state: "loading", } as InstanceSection,]),);
    for (const project of this.items) {
      const result = await loadProjectInstances(project.id, sessionToken,);

      this.instances.set(
        project.id,
        result.ok && Array.isArray(result.data.instances,)
          ? { state: "loaded", instances: result.data.instances, }
          : { state: "error", error: result.ok ? "malformed response" : result.error, },
      );
    }
  }

  /** Read-only pane: navigation keys change nothing. */
  handleInput(_data: string,): void {
    /* ponytail: no cursor — the overlay frame clips the block to the viewport */
  }

  /**
   * The load error, when there are no rows to show it beside.
   * @returns the message, or null when the rows loaded fine
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the projects block: header, per-project rollup/worktree/remote
   * lines and the tab hint. The 501 stub renders its dedicated state.
   * @param width - inner width of the overlay frame
   * @param focused - true when this pane owns the cursor
   * @returns the block rows, empty when there is nothing to show
   */
  render(_width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) {
      if (!this.unavailable) { return []; }

      return [
        `{bold}Projects${focused ? " ←" : ""}{/bold}`,
        "{gray-fg}Not available for your account yet.{/gray-fg}",
        "{gray-fg}[Tab] switch list{/gray-fg}",
      ];
    }

    const marker = focused ? " ←" : "";
    const lines: string[] = [`{bold}Projects${marker}{/bold}`,];
    for (const project of this.items) {
      lines.push(formatProjectLine(project,),);
      for (const worktree of project.worktrees) {
        lines.push(formatWorktreeLine(worktree,),);
      }

      for (const remote of project.remotes) {
        lines.push(formatRemoteLine(remote,),);
      }

      lines.push("  instances", ...formatInstanceSection(this.instances.get(project.id,),),);
    }

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);
    return lines;
  }
}
