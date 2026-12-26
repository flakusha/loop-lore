// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 350

/**
 * Scoped projects for the overlay: the projects `GET /api/v1/projects`
 * returns, with their embedded worktrees, rollup and credential-redacted
 * remotes. The HTTP call lives in ./api; this pane only lists — no writes
 * and no second screen. The D-3 principal-scope stub (501) renders as a
 * dedicated "not available for your account yet" state.
 */
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import {
  type InstanceProjectListEntry,
  loadProjectInstances,
  loadProjects,
  type ProjectSummary,
  revokeProjectInstance,
} from "./api";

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

/**
 * Stable identity of one instance row across reloads/reorders.
 * @param row - the flattened instance row
 * @returns projectId and instanceId joined by a NUL separator
 */
function rowKey(row: InstanceRow,): string {
  return `${row.projectId}\u0000${row.instance.instanceId}`;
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
function formatInstanceSection(section: InstanceSection | undefined, selectedIndex = -1,): string[] {
  if (section === undefined || section.state === "loading") {
    return ["  {gray-fg}loading instances…{/gray-fg}",];
  }

  if (section.state === "error") {
    return [`  {red-fg}instances unavailable: ${escapeMarkup(short(section.error,),)}{/red-fg}`,];
  }

  if (section.instances.length === 0) {
    return ["  {gray-fg}no instances enrolled{/gray-fg}",];
  }

  return section.instances.map((instance, index,) => {
    const line = formatInstanceLine(instance,);
    return index === selectedIndex ? `> ${line.slice(2,)}` : line;
  },);
}

/** One flattened instance row, in render order across all projects. */
interface InstanceRow {
  projectId: string;
  instance: InstanceProjectListEntry;
}

/**
 * Projects list plus per-project enrolment sections. Observations are
 * read-only except enrolment revoke (two-step `r`), mirroring the web panel.
 */
export class HarnessProjects {
  private items: ProjectSummary[] = [];
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  /** True when the server answered the D-3 501 stub for this account. */
  private unavailable = false;
  /** Enrolment sections keyed by project id, fetched alongside the list. */
  private instances = new Map<string, InstanceSection>();
  /** Shared cursor over the flattened instance rows (arrows + j/k, wraps). */
  private readonly menu: MenuList;
  /** Session token from the last load, reused by the revoke key. */
  private token: string | undefined;
  /** Row identity armed for revoke confirm (projectId + instanceId), if any. */
  private armedKey: string | null = null;
  /** True while a revoke DELETE is in flight — further presses are ignored. */
  private revoking = false;
  /** Last revoke failure, rendered under its project section only. */
  private revokeError: { projectId: string; error: string } | null = null;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.instanceRows().map((row,) => formatInstanceLine(row.instance,)),
      onSelect: () => {
        /* revoke acts on the explicit `r` key, not on Enter */
      },
      vi: true,
    },);
  }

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
    this.token = sessionToken;
    const result = await loadProjects(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.instances.clear();
      this.menu.resetCursor();
      this.armedKey = null;
      this.revokeError = null;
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
   * Fetch enrolments for every listed project; instances render per
   * project in the list and refetch whenever the project list reloads.
   * A failure lands on the section of that project only. The cursor is
   * re-keyed by row identity after the reload.
   * @param sessionToken - admin session token
   */
  private async loadInstances(sessionToken: string | undefined,): Promise<void> {
    const selected = this.selectedRow();
    const selectedIndex = this.menu.getCursor();
    this.instances = new Map(this.items.map((project,) => [project.id, { state: "loading", } as InstanceSection,]),);
    for (const project of this.items) {
      await this.loadProjectInstancesInto(project.id, sessionToken,);
    }

    this.restoreCursor(selected, selectedIndex,);
  }

  /**
   * Fetch enrolments for one project into its section.
   * @param projectId - project to fetch instances for
   * @param sessionToken - admin session token
   */
  private async loadProjectInstancesInto(projectId: string, sessionToken: string | undefined,): Promise<void> {
    const result = await loadProjectInstances(projectId, sessionToken,);

    this.instances.set(
      projectId,
      result.ok && Array.isArray(result.data.instances,)
        ? { state: "loaded", instances: result.data.instances, }
        : { state: "error", error: result.ok ? "malformed response" : result.error, },
    );
  }

  /**
   * Put the cursor back on `selected` by identity after the rows changed,
   * or clamp to the nearest valid index when that row vanished.
   * @param selected - row selected before the reload, if any
   * @param selectedIndex - cursor index before the reload
   */
  private restoreCursor(selected: InstanceRow | undefined, selectedIndex: number,): void {
    const rows = this.instanceRows();
    if (rows.length === 0) {
      this.menu.resetCursor();
      this.armedKey = null;
      return;
    }

    const key = selected === undefined ? null : rowKey(selected,);
    const index = key === null ? -1 : rows.findIndex((row,) => rowKey(row,) === key);
    this.menu.setCursor(index >= 0 ? index : selectedIndex,);
  }

  /**
   * Instance cursor keys (arrows + j/k) move through the flattened
   * instance rows; `r` arms revoke on the selected row and a second `r`
   * confirms — any other key (incl. Esc) disarms without acting.
   * @param data - raw key data from pi-tui
   */
  handleInput(data: string,): void {
    if (this.armedKey !== null) {
      this.armedKey = null;
      if (data === "r" && !this.revoking) { void this.revokeSelected(); }

      return;
    }

    if (data === "r") {
      if (this.revoking) { return; }

      const row = this.selectedRow();
      if (row !== undefined) { this.armedKey = rowKey(row,); }

      return;
    }

    this.menu.handleInput(data,);
  }

  /** @returns the instance row under the cursor, if any */
  selectedRow(): InstanceRow | undefined {
    return this.instanceRows()[this.menu.getCursor()];
  }

  /**
   * Revoke the cursor row, then refetch its project section. A 404 means
   * the row is already gone, so it refetches silently like success; any
   * other failure lands under that section only, cursor unchanged.
   * @throws never — a refusal lands on the rendered section error
   */
  async revokeSelected(): Promise<void> {
    const row = this.selectedRow();
    if (row === undefined || this.revoking) { return; }

    const selected = row;
    const selectedIndex = this.menu.getCursor();
    this.revoking = true;
    try {
      const result = await revokeProjectInstance(row.projectId, row.instance.instanceId, this.token,);
      if (!result.ok && result.status !== 404) {
        this.revokeError = { projectId: row.projectId, error: result.error, };
        return;
      }

      if (this.revokeError?.projectId === row.projectId) { this.revokeError = null; }
      await this.loadProjectInstancesInto(row.projectId, this.token,);
      this.restoreCursor(selected, selectedIndex,);
    } finally {
      this.revoking = false;
    }
  }

  /** @returns every loaded instance row across projects, in render order */
  private instanceRows(): InstanceRow[] {
    const rows: InstanceRow[] = [];
    for (const project of this.items) {
      const section = this.instances.get(project.id,);
      if (section?.state !== "loaded") { continue; }

      for (const instance of section.instances) { rows.push({ projectId: project.id, instance, },); }
    }

    return rows;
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
        `{bold}Projects${focused ? ` ${glyph("arrowLeft",)}` : ""}{/bold}`,
        "{gray-fg}Not available for your account yet.{/gray-fg}",
        "{gray-fg}[Tab] switch list{/gray-fg}",
      ];
    }

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const lines: string[] = [`{bold}Projects${marker}{/bold}`,];
    const cursor = this.menu.getCursor();
    let rowOffset = 0;
    for (const project of this.items) {
      lines.push(formatProjectLine(project,),);
      for (const worktree of project.worktrees) {
        lines.push(formatWorktreeLine(worktree,),);
      }

      for (const remote of project.remotes) {
        lines.push(formatRemoteLine(remote,),);
      }

      const section = this.instances.get(project.id,);
      const inSection = cursor - rowOffset;
      const selectedIndex = section?.state === "loaded" && inSection >= 0 && inSection < section.instances.length
        ? inSection
        : -1;

      lines.push("  instances", ...formatInstanceSection(section, selectedIndex,),);
      if (section?.state === "loaded") { rowOffset += section.instances.length; }
      if (this.revokeError?.projectId === project.id) {
        lines.push(`  {red-fg}revoke failed: ${escapeMarkup(short(this.revokeError.error,),)}{/red-fg}`,);
      }
    }

    const selected = this.selectedRow();
    if (this.armedKey !== null && selected !== undefined) {
      lines.push(
        `{yellow-fg}press r again to confirm revoke ${escapeMarkup(short(selected.instance.instanceId,),)}{/yellow-fg}`,
      );
    }

    if (selected !== undefined) {
      lines.push(`{gray-fg}[Up/Down] move  [j/k] move  [r] revoke  [Tab] switch list{/gray-fg}`,);
    } else {
      lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);
    }

    return lines;
  }
}
