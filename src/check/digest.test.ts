// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RESOURCE CONTRACT: per-test dirs under the worktree .tmp/ (cleaned in
 * afterEach); no DB, network or shared state. Deterministic and isolated.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import {
  buildCheckDigest,
  CHECK_DIGEST_KIND,
  CHECK_DIGEST_MAX_DIAGNOSTIC_CHARS,
  CHECK_DIGEST_SCHEMA_VERSION,
  type CheckDigest,
  redactSecrets,
} from "./digest";
import { formatCheckDigestText, } from "./digest-format";
import {
  CHECK_DIGEST_MAX_ENTRIES,
  digestSpoolPath,
  persistCheckDigest,
  readPersistedDigest,
} from "./digest-store";

const TMP_ROOT = join(import.meta.dir, "../..", ".tmp",);
const tempDirs: string[] = [];
function tempDir(): string {
  mkdirSync(TMP_ROOT, { recursive: true, },);
  const dir = mkdtempSync(join(TMP_ROOT, "check-digest-",),);
  tempDirs.push(dir,);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, },);
  }
},);

function passedCheck(name: string,) {
  return {
    name,
    command: "bun run test",
    passed: true,
    skipped: false,
    advisory: false,
    timedOut: false,
    exitCode: 0,
    durationMs: 1,
    output: null,
  };
}

function skippedCheck(name: string,) {
  return {
    name,
    command: "bun run test",
    passed: false,
    skipped: true,
    advisory: false,
    timedOut: false,
    exitCode: 1,
    durationMs: 1,
    output: null,
  };
}

function advisoryCheck(name: string, output = "",) {
  return {
    name,
    command: "bun run test",
    passed: false,
    skipped: false,
    advisory: true,
    timedOut: false,
    exitCode: 1,
    durationMs: 1,
    output,
  };
}

function failedCheck(name: string, output: string, extra: Record<string, unknown> = {},) {
  return {
    name,
    command: "bun run test",
    passed: false,
    skipped: false,
    advisory: false,
    timedOut: false,
    exitCode: 1,
    durationMs: 10,
    output,
    ...extra,
  };
}

function fixtureReport(runId = "run-1",) {
  const checks = [
    ...Array.from({ length: 52, }, (_, i,) => passedCheck(`pass-${i}`,),),
    ...Array.from({ length: 9, }, (_, i,) => skippedCheck(`skip-${i}`,),),
    advisoryCheck("gate-advisory", "advisory says warnings",),
    failedCheck("gate-fail-c", "first failure diagnostic",),
    failedCheck("gate-fail-a", "alpha boom",),
    failedCheck("gate-fail-b", "beta boom", { exitCode: 2, durationMs: 25, },),
  ];

  return {
    schemaVersion: 2,
    generatedAt: "2026-12-31T10:00:00.000Z",
    runId,
    worktreeName: "wt-alpha",
    branch: "dev",
    gitHead: "abc1234",
    gitDirty: true,
    passed: false,
    exitCode: 1,
    summary: {
      total: 65,
      passed: 52,
      skipped: 9,
      advisory: 1,
      failed: 3,
      failedGates: ["gate-fail-a", "gate-fail-b", "gate-fail-c",],
      durationMs: 123,
    },
    checks,
  };
}

describe("buildCheckDigest", () => {
  test("keeps skipped/advisory separate: 65/52/9/1/3 reports 3 hard failed gates", () => {
    const built = buildCheckDigest(fixtureReport(),);
    expect(built.ok,).toBe(true,);
    if (!built.ok) { return; }

    const { digest, } = built;
    expect(digest.schemaVersion,).toBe(1,);
    expect(digest.kind,).toBe("check-report-digest",);
    expect(digest.status,).toBe("failed",);
    expect(digest.counts,).toEqual({ total: 65, passed: 52, skipped: 9, advisory: 1, failed: 3, },);
    expect(digest.failedGateIds,).toEqual(["gate-fail-a", "gate-fail-b", "gate-fail-c",],);
    expect(digest.failedGateIds,).not.toContain("skip-0",);
    expect(digest.failedGateIds,).not.toContain("gate-advisory",);
    expect(digest.failedGates,).toHaveLength(3,);
    expect(digest.advisoryFailures,).toEqual(["gate-advisory",],);
    expect(digest.source,).toEqual({
      worktree: "wt-alpha",
      branch: "dev",
      head: "abc1234",
      gitDirty: true,
      runId: "run-1",
      reportedAt: "2026-12-31T10:00:00.000Z",
    },);
  });

  test("a run with only skipped/advisory caveats still has status passed", () => {
    const report = {
      runId: "run-caveat",
      passed: true,
      exitCode: 0,
      summary: { total: 3, passed: 1, skipped: 1, advisory: 1, failed: 0, failedGates: [], },
      checks: [passedCheck("ok",), skippedCheck("skip",), advisoryCheck("advisory", "red",),],
    };

    const built = buildCheckDigest(report,);
    expect(built.ok,).toBe(true,);
    if (!built.ok) { return; }
    expect(built.digest.status,).toBe("passed",);
    expect(built.digest.failedGateIds,).toEqual([],);
    expect(built.digest.counts,).toEqual({ total: 3, passed: 1, skipped: 1, advisory: 1, failed: 0, },);
  });

  test("redacts secrets, strips ANSI/control chars, and bounds the diagnostic", () => {
    const noisy =
      `\u001b[31mboom\u001b[0m Authorization: Bearer llra_supersecret123 apiKey=sk-abcdef123456 password: hunter2\nsecond line`;

    const built = buildCheckDigest({
      runId: "run-redact",
      passed: false,
      summary: { total: 1, passed: 0, skipped: 0, advisory: 0, failed: 1, failedGates: ["lint",], },
      checks: [failedCheck("lint", noisy,),],
    },);

    expect(built.ok,).toBe(true,);
    if (!built.ok) { return; }

    const diagnostic = built.digest.failedGates[0]!.diagnostic;
    expect(diagnostic,).toContain("boom",);
    expect(diagnostic,).not.toContain("llra_",);
    expect(diagnostic,).not.toContain("supersecret",);
    expect(diagnostic,).not.toContain("sk-abcdef",);
    expect(diagnostic,).not.toContain("hunter2",);
    expect(diagnostic,).not.toContain("\u001b",);
    expect(diagnostic,).not.toContain("second line",);
    expect(diagnostic,).toContain("[REDACTED]",);

    const long = buildCheckDigest({
      runId: "run-long",
      passed: false,
      summary: { total: 1, passed: 0, skipped: 0, advisory: 0, failed: 1, failedGates: ["big",], },
      checks: [failedCheck("big", `start ${"x".repeat(1000,)}`,),],
    },);

    expect(long.ok,).toBe(true,);
    if (!long.ok) { return; }
    const bounded = long.digest.failedGates[0]!.diagnostic;
    expect(bounded.length,).toBeLessThanOrEqual(CHECK_DIGEST_MAX_DIAGNOSTIC_CHARS,);
    expect(bounded.endsWith("…",),).toBe(true,);

    expect(redactSecrets('{"apiKey":"topsecret","ok":1}',),).toBe(
      '{"apiKey":"[REDACTED]","ok":1}',
    );

    expect(redactSecrets("see https://user:pass@example.test/x",),).toBe(
      "see https://user:[REDACTED]@example.test/x",
    );
  });

  test("falls back to exit code / timeout text when the output is empty", () => {
    const built = buildCheckDigest({
      runId: "run-fallback",
      passed: false,
      summary: { total: 2, passed: 0, skipped: 0, advisory: 0, failed: 2, failedGates: ["b", "a",], },
      checks: [
        failedCheck("a", "", {},),
        failedCheck("b", "\u001b[0m\n", { exitCode: 124, timedOut: true, },),
      ],
    },);

    expect(built.ok,).toBe(true,);
    if (!built.ok) { return; }
    const byName = Object.fromEntries(built.digest.failedGates.map((gate,) => [gate.name, gate,]),);
    expect(byName.a?.diagnostic,).toBe("exit code 1",);
    expect(byName.b?.status,).toBe("timed_out",);
    expect(byName.b?.diagnostic,).toBe("timed out",);
  });

  test("rejects malformed or incomplete reports instead of fabricating zeros", () => {
    for (const value of [null, "report", 42, {}, { summary: { total: 1, passed: 1, }, },]) {
      const built = buildCheckDigest(value,);
      expect(built.ok,).toBe(false,);
      if (!built.ok) { expect(built.code,).toBe("corrupt",); }
    }

    const summaryOnly = buildCheckDigest({
      runId: "run-summary-only",
      passed: false,
      summary: { total: 1, passed: 0, skipped: 0, advisory: 0, failed: 1, failedGates: ["z", "a",], },
    },);

    expect(summaryOnly.ok,).toBe(true,);
    if (summaryOnly.ok) {
      expect(summaryOnly.digest.failedGateIds,).toEqual(["a", "z",],);
    }

    const derived = buildCheckDigest({
      runId: "run-derived",
      passed: false,
      checks: [failedCheck("derived-fail", "boom",), passedCheck("derived-pass",),],
    },);

    expect(derived.ok,).toBe(true,);
    if (derived.ok) {
      expect(derived.digest.counts,).toEqual({ total: 2, passed: 1, skipped: 0, advisory: 0, failed: 1, },);
    }
  });
});

describe("digest spool persistence and lookup", () => {
  function digestFor(runId: string, reportedAt: string,): CheckDigest {
    const built = buildCheckDigest({
      ...fixtureReport(runId,),
      generatedAt: reportedAt,
    },);

    if (!built.ok) { throw new Error("fixture digest failed",); }
    return built.digest;
  }

  test("looks up latest and exact run id, with explicit not-found for unknown runs", () => {
    const dir = tempDir();
    const first = digestFor("run-1", "2026-12-31T10:00:00.000Z",);
    const second = digestFor("run-2", "2026-12-31T11:00:00.000Z",);
    persistCheckDigest(dir, first,);
    persistCheckDigest(dir, second,);

    const latest = readPersistedDigest(dir,);
    expect(latest.status,).toBe("ok",);
    if (latest.status === "ok") { expect(latest.digest.source.runId,).toBe("run-2",); }

    const exact = readPersistedDigest(dir, { runId: "run-1", },);
    expect(exact.status,).toBe("ok",);
    if (exact.status === "ok") {
      expect(exact.digest.source.runId,).toBe("run-1",);
      expect(exact.digest.counts.failed,).toBe(3,);
    }

    expect(readPersistedDigest(dir, { runId: "run-missing", },).status,).toBe("not_found",);
  });

  test("bounds retention and reports corrupt spools explicitly", () => {
    const dir = tempDir();
    for (let i = 0; i < CHECK_DIGEST_MAX_ENTRIES + 5; i++) {
      persistCheckDigest(dir, digestFor(`run-${i}`, `2026-12-31T10:${String(i,).padStart(2, "0",)}:00.000Z`,),);
    }

    const latest = readPersistedDigest(dir,);
    expect(latest.status,).toBe("ok",);
    if (latest.status === "ok") {
      expect(latest.digest.source.runId,).toBe(`run-${CHECK_DIGEST_MAX_ENTRIES + 4}`,);
    }

    expect(readPersistedDigest(dir, { runId: "run-0", },).status,).toBe("not_found",);
    writeFileSync(digestSpoolPath(dir,), "{not json", "utf8",);
    expect(readPersistedDigest(dir,).status,).toBe("corrupt",);
  });

  test("falls back to existing report files and confines run ids", () => {
    const dir = tempDir();
    const report = fixtureReport("legacy-run",);
    mkdirSync(join(dir, ".tmp",), { recursive: true, },);
    writeFileSync(join(dir, ".tmp", "check-report.json",), JSON.stringify(report,), "utf8",);
    writeFileSync(
      join(dir, ".tmp", "check-report-legacy-run.json",),
      JSON.stringify(report,),
      "utf8",
    );

    const latest = readPersistedDigest(dir,);
    expect(latest.status,).toBe("ok",);
    if (latest.status === "ok") { expect(latest.digest.source.runId,).toBe("legacy-run",); }

    const exact = readPersistedDigest(dir, { runId: "legacy-run", },);
    expect(exact.status,).toBe("ok",);

    expect(readPersistedDigest(dir, { runId: "../../etc/passwd", },).status,).toBe("not_found",);
    writeFileSync(join(dir, ".tmp", "check-report-broken.json",), "not json", "utf8",);
    expect(readPersistedDigest(dir, { runId: "broken", },).status,).toBe("corrupt",);
  });
});

describe("formatCheckDigestText", () => {
  test("prints counts, failed ids, diagnostics and advisory failures compactly", () => {
    const built = buildCheckDigest(fixtureReport(),);
    if (!built.ok) { throw new Error("fixture digest failed",); }
    const text = formatCheckDigestText(built.digest,);
    expect(text,).toContain("check report failed: wt-alpha branch dev head abc1234 dirty tree",);
    expect(text,).toContain("total 65 | passed 52 | skipped 9 | advisory 1 | failed 3",);
    expect(text,).toContain("failed gates: gate-fail-a, gate-fail-b, gate-fail-c",);
    expect(text,).toContain("  - gate-fail-a [failed exit 1]: alpha boom",);
    expect(text,).toContain("advisory failures: gate-advisory",);
    expect(text,).not.toContain("skip-0",);
  });
});

describe("digest constants", () => {
  test("schema version and kind pin the persisted contract", () => {
    expect(CHECK_DIGEST_SCHEMA_VERSION,).toBe(1,);
    expect(CHECK_DIGEST_KIND,).toBe("check-report-digest",);
  });
});
