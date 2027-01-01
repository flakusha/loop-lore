// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only worktree/finalize/ledger status collector. Produces the typed
 * `WorktreeStatusReport` behind `GET /api/v1/agent/worktrees/status` and the
 * CLI; never runs a mutating git/giwt verb and never returns secret material.
 */
import { resolve, } from "node:path";
import { readConfiguredTreeDir, } from "../../integrations/harness/repo-access/worktree-roots";
import { toDate, } from "../../utils/date";
import {
  canonicalReal,
  collectWorktreeGit,
  type EnrolledWorktree,
  listEnrolledWorktrees,
  readConfiguredBase,
  runGitReadOnly,
} from "./worktree-status-git";
import {
  defaultPidAlive,
  type LedgerLine,
  readCheckReport,
  readFinalizeLock,
  readLedger,
} from "./worktree-status-ledger";
import { deriveWorktreeState, nextActionFor, } from "./worktree-status-preflight";
import { probeGpgWarmth, readSlotOccupancy, } from "./worktree-status-runtime";
import type {
  ActiveRunInfo,
  GpgWarmth,
  LedgerRecency,
  ReadOnlyGit,
  WorktreeStatus,
  WorktreeStatusReport,
} from "./worktree-status-types";

export interface WorktreeStatusOptions {
  repoRoot: string;
  base?: string;
  /** Filter to one enrolled worktree (name, branch, or confined path). */
  worktree?: string;
  now?: () => number;
  git?: ReadOnlyGit;
  gpgProbe?: (repoRoot: string,) => Promise<GpgWarmth> | GpgWarmth;
  isPidAlive?: (pid: number,) => boolean;
  admission?: { inUse: number; ceiling: number | null };
  checkSlotDir?: string;
  availableMemMb?: number;
  activeAgentWorktrees?: number;
  ledgerDir?: string;
  ledgerRecentMs?: number;
}

/** Client-visible rejection (404 unknown/foreign, 400 malformed identifier). */
export class WorktreeStatusError extends Error {
  constructor(message: string, readonly status: number, readonly code: string,) {
    super(message,);
    this.name = "WorktreeStatusError";
  }
}

const DEFAULT_LEDGER_RECENT_MS = 30 * 60 * 1000;
const MAX_IDENTIFIER_LENGTH = 256;

function validateIdentifier(identifier: string,): void {
  if (
    identifier.length === 0 ||
    identifier.length > MAX_IDENTIFIER_LENGTH ||
    identifier.includes("\0",) ||
    /(^|[\\/])\.\.([\\/]|$)/.test(identifier,)
  ) {
    throw new WorktreeStatusError("invalid worktree identifier", 400, "invalid_worktree",);
  }
}

function matchEnrolledWorktree(
  worktrees: EnrolledWorktree[],
  identifier: string,
  canonicalRepoRoot: string,
): EnrolledWorktree | undefined {
  const direct = worktrees.find((wt,) => wt.name === identifier || wt.branch === identifier);
  if (direct !== undefined) { return direct; }
  const resolved = identifier.startsWith("/",) ? resolve(identifier,) : resolve(canonicalRepoRoot, identifier,);
  return worktrees.find((wt,) => wt.path === resolved);
}

function activeFromLedger(
  records: LedgerLine[],
  isPidAlive: (pid: number,) => boolean,
): { finalize: ActiveRunInfo | null; check: ActiveRunInfo | null } {
  const finished = new Set<string>();
  for (const record of records) {
    if (
      record.run !== null &&
      (record.state === "finished" || record.state === "failed" || record.state === "aborted")
    ) {
      finished.add(record.run,);
    }
  }

  let finalize: LedgerLine | null = null;
  let check: LedgerLine | null = null;
  for (const record of records) {
    if (record.state !== "in-progress" || record.run === null || finished.has(record.run,)) { continue; }
    if (record.pid !== null && !isPidAlive(record.pid,)) { continue; }
    const cmd = record.cmd ?? "";
    if (/finalize/i.test(cmd,)) {
      finalize = record;
    } else if (/check/i.test(cmd,) && check === null) {
      check = record;
    }
  }

  const toInfo = (record: LedgerLine | null,): ActiveRunInfo | null =>
    record === null
      ? null
      : { pid: record.pid, run: record.run, branch: record.branch, queued: 0, held: false, };

  return { finalize: toInfo(finalize,), check: toInfo(check,), };
}

function ledgerRecencyFor(
  records: LedgerLine[],
  ledgerPresent: boolean,
  branch: string | null,
  nowMs: number,
  recentMs: number,
): LedgerRecency {
  if (branch === null) {
    return { present: ledgerPresent, recent: false, lastAt: null, lastSeq: null, lastCmd: null, lastState: null, };
  }

  let last: LedgerLine | null = null;
  for (const record of records) {
    if (record.branch === branch) { last = record; }
  }

  if (last === null) {
    return { present: ledgerPresent, recent: false, lastAt: null, lastSeq: null, lastCmd: null, lastState: null, };
  }

  const tsMs = last.ts === null ? Number.NaN : toDate(last.ts,).getTime();
  return {
    present: ledgerPresent,
    recent: Number.isFinite(tsMs,) && nowMs - tsMs <= recentMs,
    lastAt: last.ts,
    lastSeq: last.seq,
    lastCmd: last.cmd,
    lastState: last.state,
  };
}

/**
 * Collect the read-only status report for all enrolled worktrees (or one).
 * @param opts - repo root plus injectable git/gpg/pid/slot seams for tests
 * @returns typed status report; throws WorktreeStatusError on bad identifiers
 */
export async function collectWorktreeStatus(opts: WorktreeStatusOptions,): Promise<WorktreeStatusReport> {
  const canonicalRepoRoot = canonicalReal(resolve(opts.repoRoot,),);
  if (canonicalRepoRoot === null) { throw new Error("repository root unavailable",); }
  const base = opts.base !== undefined && /^(?!-)[A-Za-z0-9._/-]+$/.test(opts.base,) && !opts.base.includes("..",)
    ? opts.base
    : readConfiguredBase(canonicalRepoRoot,);

  const treeDir = readConfiguredTreeDir(canonicalRepoRoot,);
  const git = opts.git ?? runGitReadOnly;
  const isPidAlive = opts.isPidAlive ?? defaultPidAlive;
  const nowMs = (opts.now ?? Date.now)();
  const recentMs = opts.ledgerRecentMs ?? DEFAULT_LEDGER_RECENT_MS;

  const enrolled = await listEnrolledWorktrees(canonicalRepoRoot, git, treeDir,);
  let selected = enrolled.worktrees;
  if (opts.worktree !== undefined) {
    validateIdentifier(opts.worktree,);
    const match = matchEnrolledWorktree(enrolled.worktrees, opts.worktree, canonicalRepoRoot,);
    if (match === undefined) {
      throw new WorktreeStatusError("unknown or foreign worktree", 404, "unknown_worktree",);
    }

    selected = [match,];
  }

  const ledger = readLedger(canonicalRepoRoot, { ledgerDir: opts.ledgerDir, treeDir, },);
  const lock = readFinalizeLock(canonicalRepoRoot, isPidAlive,);
  const ledgerActive = activeFromLedger(ledger.records, isPidAlive,);
  let activeFinalize: ActiveRunInfo | null = null;
  if (lock.lockAlive || ledgerActive.finalize !== null || lock.queued > 0) {
    activeFinalize = {
      pid: lock.lockAlive ? lock.pid : (ledgerActive.finalize?.pid ?? null),
      run: ledgerActive.finalize?.run ?? null,
      branch: ledgerActive.finalize?.branch ?? null,
      queued: lock.queued,
      held: lock.lockAlive || lock.queued > 0,
    };
  }

  let gpg: GpgWarmth;
  try {
    gpg = await (opts.gpgProbe ?? probeGpgWarmth)(canonicalRepoRoot,);
  } catch {
    gpg = { state: "unknown", reason: "probe-failed", };
  }

  const slots = readSlotOccupancy({
    admission: opts.admission,
    checkSlotDir: opts.checkSlotDir,
    availableMemMb: opts.availableMemMb,
    activeAgentWorktrees: opts.activeAgentWorktrees,
  },);

  const statuses: WorktreeStatus[] = [];
  for (const wt of selected) {
    const facts = await collectWorktreeGit({
      cwd: wt.path,
      base,
      canonicalRepoRoot,
      git,
    },);

    const lastCheck = readCheckReport(wt.path,);
    const ledgerRecency = ledgerRecencyFor(ledger.records, ledger.present, wt.branch, nowMs, recentMs,);
    const wtActiveFinalize = activeFinalize !== null &&
        (activeFinalize.branch === null || activeFinalize.branch === wt.branch)
      ? { ...activeFinalize, }
      : null;

    const wtActiveCheck = ledgerActive.check !== null && ledgerActive.check.branch === wt.branch
      ? { ...ledgerActive.check, }
      : null;

    const derived = deriveWorktreeState({
      error: facts.error,
      rebaseInProgress: facts.rebaseInProgress,
      activeFinalize: wtActiveFinalize,
      dirty: facts.dirty,
      slots,
      gpg,
      behind: facts.behind,
    },);

    const status: WorktreeStatus = {
      name: wt.name,
      path: wt.path,
      branch: wt.branch,
      base,
      state: derived.state,
      blockers: derived.blockers,
      clean: facts.clean,
      dirty: facts.dirty,
      ahead: facts.ahead,
      behind: facts.behind,
      rebaseInProgress: facts.rebaseInProgress,
      activeFinalize: wtActiveFinalize,
      activeCheck: wtActiveCheck,
      ledger: ledgerRecency,
      lastCheck,
      nextAction: nextActionFor(derived.state, {
        name: wt.name,
        base,
        behind: facts.behind,
        activeFinalize: wtActiveFinalize,
      },),
      ...(facts.error === undefined ? {} : { error: facts.error, }),
    };

    statuses.push(status,);
  }

  return {
    repoRoot: canonicalRepoRoot,
    base,
    generatedAt: toDate(nowMs,).toISOString(),
    gpg,
    slots,
    activeFinalize,
    activeCheck: ledgerActive.check,
    worktrees: statuses,
    errors: enrolled.errors,
  };
}
