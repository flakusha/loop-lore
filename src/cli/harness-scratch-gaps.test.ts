// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for the harness scratch CLI layer: the compact human
 * renderer for every subcommand payload and the CLI flag validation paths
 * that wrap the shared scratch service.
 */
import { describe, expect, test, } from "bun:test";
import { formatHarnessScratchHuman, harnessScratchClaim, harnessScratchPrune, } from "./harness-scratch";

describe("formatHarnessScratchHuman", () => {
  test("claim payload renders run id, path, expiry and keep flag", () => {
    const withKeep = formatHarnessScratchHuman("claim", {
      runId: "run-1",
      path: "/repo/.tmp/runs/run-1",
      manifest: { keep: true, expiresAt: "tomorrow", },
    },);

    expect(withKeep,).toBe("claimed run-1 at /repo/.tmp/runs/run-1 (expires tomorrow, keep)",);

    const noKeep = formatHarnessScratchHuman("claim", {
      runId: "run-2",
      path: "/repo/.tmp/runs/run-2",
      manifest: { keep: false, expiresAt: "soon", },
    },);

    expect(noKeep,).toBe("claimed run-2 at /repo/.tmp/runs/run-2 (expires soon)",);
  });

  test("release payload renders run id and path", () => {
    expect(
      formatHarnessScratchHuman("release", { runId: "run-1", path: "/repo/.tmp/runs/run-1", },),
    ).toBe("released run-1 at /repo/.tmp/runs/run-1",);
  });

  test("empty list payload says so; populated list renders one tab-separated line per run", () => {
    expect(formatHarnessScratchHuman("list", [],),).toBe("no scratch runs",);
    const rendered = formatHarnessScratchHuman("list", [
      { runId: "run-1", status: "active", expired: false, keep: true, expiresAt: "t1", path: "/p1", },
      { runId: "run-2", status: "released", expired: true, expiresAt: "t2", path: "/p2", error: "bad manifest", },
    ],);

    const lines = rendered.split("\n",);
    expect(lines[0],).toBe("run-1\tactive,ttl-active,keep\tt1\t/p1",);
    expect(lines[1],).toBe("run-2\treleased,expired\tt2\t/p2 - bad manifest",);
  });

  test("prune payload renders mode, per-class summaries, entries, deletions and errors", () => {
    const summary = (count: number, bytes: number, files: number,) => ({ count, bytes, files, symlinks: 0, });
    const rendered = formatHarnessScratchHuman("prune", {
      dryRun: false,
      summary: {
        safe: summary(2, 10, 2,),
        "needs-review": summary(1, 5, 1,),
        preserve: { count: 1, bytes: 2, files: 0, symlinks: 2, },
      },
      entries: [
        { name: "tmp", classification: "safe", bytes: 10, files: 2, symlinks: 0, reason: "known scratch pattern", },
        { name: ".env", classification: "needs-review", bytes: 5, files: 1, symlinks: 0, reason: "secret-bearing", },
      ],
      deleted: ["tmp/x", "tmp/y",],
      errors: ["cannot read /p/locked",],
    },);

    const lines = rendered.split("\n",);
    expect(lines[0],).toBe(
      "prune (applied): safe 2 (10 B, 2 files),needs-review 1 (5 B, 1 files),preserve 1 (2 B, 0 files, 2 symlinks)",
    );

    expect(lines[1],).toBe("safe: tmp (10 B, 2 files) - known scratch pattern",);
    expect(lines[2],).toBe("needs-review: .env (5 B, 1 files) - secret-bearing",);
    expect(lines[3],).toBe("deleted 2: tmp/x, tmp/y",);
    expect(lines[4],).toBe("error: cannot read /p/locked",);
    expect(lines,).toHaveLength(5,);
  });

  test("dry-run prune with safe candidates appends the --yes hint; applied prune does not", () => {
    const base = {
      summary: {
        safe: { count: 1, bytes: 1, files: 1, symlinks: 0, },
        "needs-review": { count: 0, bytes: 0, files: 0, symlinks: 0, },
        preserve: { count: 0, bytes: 0, files: 0, symlinks: 0, },
      },
      entries: [],
      deleted: [],
      errors: [],
    };

    const dryRun = formatHarnessScratchHuman("prune", { ...base, dryRun: true, },);
    expect(dryRun,).toContain("(dry-run)",);
    expect(dryRun,).toContain("hint: rerun with --yes to delete safe entries",);

    const applied = formatHarnessScratchHuman("prune", { ...base, dryRun: false, },);
    expect(applied,).toContain("(applied)",);
    expect(applied,).not.toContain("hint:",);
  });
});

describe("harnessScratchClaim flag validation", () => {
  test("non-integer and non-positive --ttl-ms are rejected before touching the scratch root", () => {
    expect(harnessScratchClaim({ ttlMs: "abc", },),).toEqual({
      ok: false,
      error: "--ttl-ms must be a positive integer",
    },);

    expect(harnessScratchClaim({ ttlMs: "1.5", },).ok,).toBe(false,);
    expect(harnessScratchClaim({ ttlMs: "0", },).ok,).toBe(false,);
    expect(harnessScratchClaim({ ttlMs: "-10", },).ok,).toBe(false,);
  });

  test("integer --ttl-ms is accepted (error comes from the scratch service, not the CLI)", () => {
    const result = harnessScratchClaim({ ttlMs: "5000", repoRoot: "/definitely/missing-root", },);
    if (result.ok) {
      expect(Number.isInteger(result.data.manifest.ttlMs,),).toBe(true,);
    } else {
      expect(result.error,).not.toContain("--ttl-ms",);
    }
  });
});

describe("harnessScratchPrune flag validation", () => {
  test("negative and fractional --recent-ms are rejected before touching the scratch root", () => {
    expect(harnessScratchPrune({ recentMs: "-1", },),).toEqual({
      ok: false,
      error: "--recent-ms must be a non-negative integer",
    },);

    expect(harnessScratchPrune({ recentMs: "0.5", },).ok,).toBe(false,);
    expect(harnessScratchPrune({ recentMs: "abc", },).ok,).toBe(false,);
  });

  test("zero --recent-ms is a valid window (error comes from the scratch service, not the CLI)", () => {
    const result = harnessScratchPrune({ recentMs: "0", repoRoot: "/definitely/missing-root", },);
    if (result.ok) {
      expect(result.data.dryRun,).toBe(false,);
    } else {
      expect(result.error,).not.toContain("--recent-ms",);
    }
  });
});
