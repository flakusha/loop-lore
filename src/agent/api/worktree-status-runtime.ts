// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only runtime collectors: slot occupancy (shared admission budget,
 * giwt check slots, agent worktree cap) and a bounded GPG cache probe.
 */
import { lstatSync, readdirSync, readFileSync, } from "node:fs";
import { freemem, homedir, } from "node:os";
import { join, } from "node:path";
import { scrubEnv, } from "../../integrations/harness/env-scrub";
import { sharedAdmissionBudget, } from "../../integrations/harness/shared-admission-budget";
import { MAX_WORKTREES_GLOBAL, } from "./sandbox";
import type {
  AdmissionOccupancy,
  AgentWorktreeOccupancy,
  CheckSlotOccupancy,
  GpgWarmth,
  SlotOccupancy,
} from "./worktree-status-types";

/** Process-wide admission + giwt check slots + agent worktree cap. */
export function readSlotOccupancy(opts: {
  admission?: { inUse: number; ceiling: number | null };
  checkSlotDir?: string;
  availableMemMb?: number;
  activeAgentWorktrees?: number;
} = {},): SlotOccupancy {
  const budget = sharedAdmissionBudget();
  const inUse = opts.admission?.inUse ?? budget.inUse;
  const ceiling = opts.admission ? opts.admission.ceiling : (budget.ceiling ?? null);
  const admission: AdmissionOccupancy = { inUse, ceiling, busy: ceiling !== null && inUse >= ceiling, };

  const slotDir = opts.checkSlotDir ?? process.env.GIWT_CHECK_SLOT_DIR ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache",), "giwt", "check-slots",);

  let occupied = 0;
  try {
    for (const entry of readdirSync(slotDir, { withFileTypes: true, },)) {
      if (entry.isDirectory() && /^\d+$/.test(entry.name,)) { occupied++; }
    }
  } catch {
    // absent check-slot dir means nothing is running
  }

  const memMb = opts.availableMemMb ?? Math.floor(freemem() / (1024 * 1024),);
  const capacity = Math.max(1, Math.floor(memMb / 4096,),);
  const checkSlots: CheckSlotOccupancy = { occupied, capacity, busy: occupied >= capacity, };
  const active = opts.activeAgentWorktrees ?? 0;
  const agentWorktrees: AgentWorktreeOccupancy = {
    active,
    max: MAX_WORKTREES_GLOBAL,
    busy: active >= MAX_WORKTREES_GLOBAL,
  };

  return {
    admission,
    checkSlots,
    agentWorktrees,
    busy: admission.busy || checkSlots.busy || agentWorktrees.busy,
  };
}

const GPG_KEY_RE = /^AGENT_GPG_KEY_ID\s*=\s*["']?([A-Fa-f0-9]{8,40})["']?\s*$/m;

/**
 * Honest warm/cold GPG cache probe: a bounded, cancel-mode trial sign that
 * can never prompt or print key material. The key id is read only to pass
 * to gpg; neither it nor credentials content leaves this function.
 */
export async function probeGpgWarmth(repoRoot: string, timeoutMs = 3_000,): Promise<GpgWarmth> {
  if (process.env.CHECK_SKIP_GPG_PRECHECK === "1") { return { state: "skipped", reason: "precheck-disabled", }; }
  let keyId: string | null = null;
  try {
    const credentials = join(repoRoot, ".credentials.env",);
    const stat = lstatSync(credentials,);
    if (!stat.isFile()) { return { state: "cold", reason: "no-credentials", }; }
    if (stat.size > 64 * 1024) { return { state: "unknown", reason: "credentials-unreadable", }; }
    keyId = GPG_KEY_RE.exec(readFileSync(credentials, "utf8",),)?.[1] ?? null;
  } catch {
    return { state: "cold", reason: "no-credentials", };
  }

  if (keyId === null) { return { state: "cold", reason: "no-key-id", }; }
  try {
    const child = Bun.spawn({
      cmd: [
        "gpg",
        "--batch",
        "--yes",
        "--pinentry-mode",
        "cancel",
        "--status-fd",
        "1",
        "--local-user",
        keyId,
        "--clearsign",
        "--output",
        "/dev/null",
      ],
      env: scrubEnv(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    },);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs,);

    try {
      const stdout = await new Response(child.stdout,).text();
      const code = await child.exited;
      if (timedOut) { return { state: "unknown", reason: "probe-timeout", }; }
      return code === 0 && /SIG_CREATED/.test(stdout,)
        ? { state: "warm", }
        : { state: "cold", reason: "cache-cold", };
    } finally {
      clearTimeout(timer,);
    }
  } catch {
    return { state: "unknown", reason: "gpg-unavailable", };
  }
}
