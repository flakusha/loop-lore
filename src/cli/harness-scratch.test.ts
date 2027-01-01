// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { join, } from "node:path";
import {
  formatHarnessScratchHuman,
  harnessScratchClaim,
  harnessScratchList,
  harnessScratchPrune,
  harnessScratchRelease,
} from "./harness-scratch";

const SCRATCH_PARENT = join(process.cwd(), ".tmp",);
let root = "";

beforeEach(() => {
  fs.mkdirSync(SCRATCH_PARENT, { recursive: true, },);
  root = fs.mkdtempSync(join(SCRATCH_PARENT, "harness-scratch-cli-",),);
},);

afterEach(() => {
  if (root !== "") { fs.rmSync(root, { recursive: true, force: true, },); }
},);

describe("lolo harness scratch wrappers", () => {
  test("claim/list/release round-trip and validate numeric flags", () => {
    expect(harnessScratchClaim({ repoRoot: root, runId: "cli-run", ttlMs: "abc", },).ok,).toBe(false,);
    expect(harnessScratchClaim({ repoRoot: root, runId: "cli-run", ttlMs: "0", },).ok,).toBe(false,);
    expect(harnessScratchPrune({ repoRoot: root, recentMs: "-1", },).ok,).toBe(false,);

    const claimed = harnessScratchClaim({
      repoRoot: root,
      runId: "cli-run",
      ttlMs: "60000",
      keep: true,
    },);

    expect(claimed.ok,).toBe(true,);
    if (!claimed.ok) { return; }

    expect(claimed.data.runId,).toBe("cli-run",);
    expect(claimed.data.manifest.keep,).toBe(true,);
    expect(formatHarnessScratchHuman("claim", claimed.data,),).toContain("claimed cli-run at ",);
    expect(formatHarnessScratchHuman("claim", claimed.data,),).toContain(", keep)",);

    const listed = harnessScratchList({ repoRoot: root, },);
    expect(listed.ok,).toBe(true,);
    if (listed.ok) {
      expect(listed.data.map((run,) => run.runId),).toEqual(["cli-run",],);
      expect(formatHarnessScratchHuman("list", listed.data,),).toContain("cli-run\tactive",);
    }

    expect(formatHarnessScratchHuman("list", [],),).toBe("no scratch runs",);

    const released = harnessScratchRelease({ repoRoot: root, runId: "cli-run", },);
    expect(released.ok,).toBe(true,);
    if (released.ok) {
      expect(released.data.manifest.status,).toBe("released",);
      expect(formatHarnessScratchHuman("release", released.data,),).toContain("released cli-run at ",);
    }
  });

  test("prune returns a dry-run result and human formatting renders entries and hints", () => {
    const pruned = harnessScratchPrune({ repoRoot: root, recentMs: "0", },);
    expect(pruned.ok,).toBe(true,);
    if (pruned.ok) {
      expect(pruned.data.dryRun,).toBe(true,);
      expect(formatHarnessScratchHuman("prune", pruned.data,),).toContain("prune (dry-run):",);
    }

    const formatted = formatHarnessScratchHuman("prune", {
      repoRoot: root,
      tmpRoot: join(root, ".tmp",),
      dryRun: true,
      applied: false,
      entries: [{
        name: "scratch-old",
        path: join(root, ".tmp", "scratch-old",),
        kind: "directory",
        classification: "safe",
        reason: "known scratch dir",
        bytes: 12,
        files: 2,
        symlinks: 1,
      },],
      summary: {
        safe: { count: 1, bytes: 12, files: 2, symlinks: 1, },
        "needs-review": { count: 0, bytes: 0, files: 0, symlinks: 0, },
        preserve: { count: 0, bytes: 0, files: 0, symlinks: 0, },
      },
      deleted: ["scratch-old",],
      errors: ["one warning",],
    },);

    expect(formatted,).toContain(
      "prune (dry-run): safe 1 (12 B, 2 files, 1 symlinks),needs-review 0 (0 B, 0 files),preserve 0 (0 B, 0 files)",
    );

    expect(formatted,).toContain("safe: scratch-old (12 B, 2 files, 1 symlinks) - known scratch dir",);
    expect(formatted,).toContain("deleted 1: scratch-old",);
    expect(formatted,).toContain("error: one warning",);
    expect(formatted,).toContain("hint: rerun with --yes to delete safe entries",);
  });
});
