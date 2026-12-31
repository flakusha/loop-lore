// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure state derivation + preflight decisions over collected worktree facts.
 * No filesystem or git access happens here, so spawn/finalize/commit callers
 * can reuse the same refusal rules without duplicating giwt checks.
 */
import {
  type ActiveRunInfo,
  type DirtyCounts,
  type GpgWarmth,
  type PreflightAction,
  type PreflightBlocker,
  type PreflightResult,
  type SlotOccupancy,
  STATE_PRIORITY,
  type WorktreeState,
  type WorktreeStatus,
  type WorktreeStatusReport,
} from "./worktree-status-types";

/** Runtime guard for the CLI/API `--action` value. */
export function isPreflightAction(value: string,): value is PreflightAction {
  return value === "finalize" || value === "commit" || value === "check" || value === "spawn";
}

/** Inputs for the ordered readiness state derivation. */
export interface StateFacts {
  error?: string;
  rebaseInProgress: boolean;
  activeFinalize: ActiveRunInfo | null;
  dirty: DirtyCounts;
  slots: SlotOccupancy;
  gpg: GpgWarmth;
  behind: number | null;
}

/** Derive the primary state + full blocker list in refusal-priority order. */
export function deriveWorktreeState(facts: StateFacts,): { state: WorktreeState; blockers: WorktreeState[] } {
  const present = new Set<WorktreeState>();
  if (facts.error !== undefined) { present.add("unknown",); }
  if (facts.rebaseInProgress) { present.add("rebase-in-progress",); }
  if (facts.activeFinalize !== null) { present.add("active-finalize",); }
  if (facts.dirty.total > 0) { present.add("dirty",); }
  if (facts.slots.busy) { present.add("slot-busy",); }
  if (facts.gpg.state === "cold") { present.add("gpg-cold",); }
  if (facts.behind !== null && facts.behind > 0) { present.add("behind",); }
  const blockers = STATE_PRIORITY.filter((state,) => present.has(state,));
  return { state: blockers[0] ?? "ready", blockers, };
}

export interface NextActionContext {
  name?: string;
  base?: string;
  behind?: number | null;
  activeFinalize?: ActiveRunInfo | null;
}

/** Short operator hint for one state. */
export function nextActionFor(state: WorktreeState, ctx: NextActionContext = {},): string {
  switch (state) {
    case "ready":
      return "ready — no blockers";
    case "dirty":
      return `commit or stash uncommitted changes in ${ctx.name ?? "the worktree"} before finalize`;
    case "behind":
      return `behind ${ctx.base ?? "base"} by ${ctx.behind ?? 0}; finalize will rebase (or rebase first)`;
    case "rebase-in-progress":
      return `finish or abort the in-progress rebase in ${ctx.name ?? "the worktree"}`;
    case "active-finalize":
      return ctx.activeFinalize?.pid
        ? `wait for the active finalize (pid ${ctx.activeFinalize.pid}) before retrying`
        : "wait for the active finalize before retrying";
    case "slot-busy":
      return "wait for a free slot (admission/check/worktree capacity reached)";
    case "gpg-cold":
      return "run `giwt gpg-unlock` to warm the signing cache";
    case "branch-in-use":
      return "branch is already checked out; pick a new branch or use the existing worktree";
    case "unknown":
      return "inspect the worktree manually; status is unavailable";
  }
}

function blockerMessage(state: WorktreeState, wt: WorktreeStatus, report: WorktreeStatusReport,): string {
  switch (state) {
    case "unknown":
      return wt.error ?? "worktree state is unknown";
    case "rebase-in-progress":
      return "rebase is in progress";
    case "active-finalize": {
      const active = report.activeFinalize ?? wt.activeFinalize;
      return active?.branch
        ? `active finalize on ${active.branch} holds the repository lock`
        : "an active finalize holds the repository lock";
    }

    case "dirty":
      return `worktree has ${wt.dirty.total} uncommitted change(s)`;
    case "slot-busy":
      return "all admission/check/worktree slots are busy";
    case "gpg-cold":
      return "GPG signing cache is cold";
    case "behind":
      return `behind ${wt.base} by ${wt.behind ?? 0}`;
    case "branch-in-use":
      return "branch is already checked out";
    case "ready":
      return "ready";
  }
}

/** Action-specific preflight for one worktree status. */
export function preflightWorktree(
  report: WorktreeStatusReport,
  wt: WorktreeStatus,
  action: PreflightAction = "finalize",
): PreflightResult {
  const present = new Set<WorktreeState>(wt.blockers,);
  if (action !== "spawn" && report.activeFinalize !== null) { present.add("active-finalize",); }
  const blockers: PreflightBlocker[] = [];
  const warnings: string[] = [];
  for (const state of STATE_PRIORITY) {
    if (!present.has(state,)) { continue; }
    if (state === "behind") {
      warnings.push(blockerMessage(state, wt, report,),);
      continue;
    }

    if (state === "dirty" && action === "commit") {
      warnings.push("uncommitted changes are the commit payload",);
      continue;
    }

    if (state === "branch-in-use") { continue; }
    blockers.push({ state, message: blockerMessage(state, wt, report,), },);
  }

  if (report.gpg.state === "unknown") { warnings.push("GPG cache state could not be probed",); }
  if (wt.lastCheck?.passed === false) { warnings.push("last check report failed",); }
  const ok = blockers.length === 0;
  const state = blockers[0]?.state ?? (present.has("behind",) ? "behind" : "ready");
  const behindHint = state === "behind"
    ? nextActionFor("behind", { name: wt.name, base: wt.base, behind: wt.behind, },)
    : `ready for ${action}`;

  return {
    ok,
    state,
    action,
    target: { kind: "worktree", name: wt.name, branch: wt.branch, path: wt.path, },
    blockers,
    warnings,
    nextAction: ok
      ? behindHint
      : nextActionFor(state, {
        name: wt.name,
        base: wt.base,
        behind: wt.behind,
        activeFinalize: report.activeFinalize ?? wt.activeFinalize,
      },),
  };
}

function spawnBlockerMessage(state: WorktreeState, report: WorktreeStatusReport, branch: string | null,): string {
  switch (state) {
    case "active-finalize": {
      const active = report.activeFinalize;
      return active?.branch
        ? `active finalize on ${active.branch} holds the repository lock`
        : "an active finalize holds the repository lock";
    }

    case "slot-busy":
      return "admission/check/worktree slots are busy";
    case "gpg-cold":
      return "GPG signing cache is cold";
    case "branch-in-use":
      return `branch ${branch ?? ""} is already checked out`;
    default:
      return "spawn preflight refused";
  }
}

/** Repo-level preflight for spawning a new worktree. */
export function preflightSpawn(
  report: WorktreeStatusReport,
  opts: { branch?: string | null; base?: string } = {},
): PreflightResult {
  const branch = opts.branch ?? null;
  const base = opts.base ?? report.base;
  const present = new Set<WorktreeState>();
  if (report.activeFinalize !== null) { present.add("active-finalize",); }
  if (report.slots.busy) { present.add("slot-busy",); }
  if (report.gpg.state === "cold") { present.add("gpg-cold",); }
  if (
    branch !== null &&
    report.worktrees.some((wt,) => wt.branch === branch || wt.name === branch)
  ) {
    present.add("branch-in-use",);
  }

  const blockers: PreflightBlocker[] = STATE_PRIORITY.filter((state,) => present.has(state,))
    .map((state,) => ({ state, message: spawnBlockerMessage(state, report, branch,), }));

  const warnings = report.gpg.state === "unknown" ? ["GPG cache state could not be probed",] : [];
  const ok = blockers.length === 0;
  const state = blockers[0]?.state ?? "ready";
  return {
    ok,
    state,
    action: "spawn",
    target: { kind: "spawn", branch, base, },
    blockers,
    warnings,
    nextAction: ok
      ? "ready to spawn worktree"
      : nextActionFor(state, { base, activeFinalize: report.activeFinalize, },),
  };
}
