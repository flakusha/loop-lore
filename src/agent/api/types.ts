// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Injectable seams shared by the agent worktree + check route plugins. */
import type { GpgUnlockOptions, } from "../../harness/gpg-unlock";
import type { ResolveWorkCredentialsOptions, WorkCredentials, WorkPrincipal, } from "../../harness/work-credentials";
import type { AnnexAdvisory, } from "./annex-advisory";
import type { AgentAuthDeps, } from "./auth";
import type { WaitWorktreeSlotOptions, WorktreeSlotOutcome, } from "./queue";

/** One pinned-giwt invocation. The command is a whitelisted subcommand. */
export interface GiwtInvocation {
  /** Repo toplevel — also the directory holding the pinned giwt CLI. */
  cwd: string;
  command: "commit-wt" | "finalize" | "gpg-unlock";
  /** Validated argv tail (branch, message flags); never a shell string. */
  args: string[];
  /** Optional environment overrides merged over process.env when spawning. */
  env?: Record<string, string>;
}

/** Captured outcome of a giwt invocation; a non-zero code is never a success. */
export interface GiwtResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Test/embedder seam: no real git, GPG or filesystem writes required. */
export type RunGiwt = (
  invocation: GiwtInvocation,
) => Promise<GiwtResult> | GiwtResult;

export interface SpawnArgs {
  cwd: string;
  branch: string;
  base: string | undefined;
  path: string;
}

/** Outcome of a worktree spawn — advisory-only annex findings, never a failure. */
export interface SpawnResult {
  /** Annex findings for the spawned worktree; absent when the repo has no annex store. */
  annex?: AnnexAdvisory;
}

export type SpawnWorktree = (args: SpawnArgs,) => Promise<SpawnResult>;

export interface RemoveArgs {
  cwd: string;
  path: string;
}

export type RemoveWorktree = (args: RemoveArgs,) => Promise<void>;

export type MeasureDirectoryBytes = (path: string, budgetBytes?: number,) => Promise<number>;

/** Slot-queue seam so route tests never wait on real timers. */
export type WaitWorktreeSlot = (
  options: WaitWorktreeSlotOptions,
) => Promise<WorktreeSlotOutcome>;

/** A running `bun run check` process, consumed by the SSE handler. */
export interface CheckExecution {
  stream: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill: () => void;
}

export type RunCheck = (args: {
  cwd: string;
  gates: string | undefined;
},) => Promise<CheckExecution> | CheckExecution;

/** Arguments for reading a worktree patch (the commit gate scan input). */
export interface StagedDiffArgs {
  /** Repo toplevel — also the directory holding the pinned giwt CLI. */
  cwd: string;
  /** Agent worktree directory the diff is read from. */
  path: string;
  /** Hard byte ceiling; readers must refuse rather than truncate past it. */
  limitBytes: number;
}

/** Test/embedder seam: production reads via pinned giwt `git diff HEAD`. */
export type ReadStagedDiff = (
  args: StagedDiffArgs,
) => Promise<string>;

export interface AgentRouteOpts extends AgentAuthDeps {
  /** Git toplevel used as the spawn cwd and the worktree parent dir. */
  repoRoot?: string;
  spawnWorktree?: SpawnWorktree;
  removeWorktree?: RemoveWorktree;
  measureDirectoryBytes?: MeasureDirectoryBytes;
  /** Slot-queue override (default: the shared `worktreeSlotQueue`). */
  waitWorktreeSlot?: WaitWorktreeSlot;
  runCheck?: RunCheck;
  /** Pinned giwt runner (tests inject a fake; production spawns the CLI). */
  runGiwt?: RunGiwt;
  /** Patch reader for the commit secret-scan gate (tests inject a fake). */
  readStagedDiff?: ReadStagedDiff;
  /** Byte cap for the patch the commit gate scans (default 1,000,000). */
  maxPatchBytes?: number;
  /** Added paths containing any substring skip the secret scan (fixtures). */
  secretScanAllowlist?: readonly string[];
  /** Directory holding `.plan/tickets/*.md` (ticket routes only). */
  ticketsDir?: string;
  now?: () => number;
  /** Work-credential resolver (tests inject a fake; default reads creds files). */
  resolveWorkCredentials?: (
    principal: WorkPrincipal,
    options?: ResolveWorkCredentialsOptions,
  ) => Promise<WorkCredentials | null>;
  /** GPG unlock seam (tests inject a fake; default invokes giwt gpg-unlock). */
  unlockGpg?: (
    principal: WorkPrincipal,
    creds: WorkCredentials,
    options?: GpgUnlockOptions,
  ) => Promise<{ ok: boolean; error?: string }>;
}
