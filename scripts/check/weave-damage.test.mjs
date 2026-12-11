// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Pins the two halves of the weave-damage gate that a later edit could
// silently break: the MIN_DUPE_LENGTH boundary (a run of normal `});` shape
// must never register) and the "no baseline" skip for paths absent at the
// base ref. Without the skip every new file is scored against zero, so any
// legitimate >15-char repeat in it reads as weave damage.

import { expect, test, } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { advisoryDriftFiles, countConsecutiveDupes, hasDiffVsBase, } from "./weave-damage.mjs";

const fifteen = '"aaaaaaaaaaaaa"'; // 15 chars — must NOT register
const sixteen = '"aaaaaaaaaaaaaa"'; // 16 chars — must register

test("a repeat at the length boundary does not register", () => {
  expect(fifteen.length,).toBe(15,);
  expect(countConsecutiveDupes(`${fifteen}\n${fifteen}\n`,),).toBe(0,);
});

test("a repeat one character past the boundary registers", () => {
  expect(sixteen.length,).toBe(16,);
  expect(countConsecutiveDupes(`${sixteen}\n${sixteen}\n`,),).toBe(1,);
});

test("a run of N identical lines counts N-1 pairs", () => {
  expect(countConsecutiveDupes(`${sixteen}\n${sixteen}\n${sixteen}\n`,),).toBe(2,);
});

test("no duplicates and degenerate input count zero", () => {
  expect(countConsecutiveDupes("",),).toBe(0,);
  expect(countConsecutiveDupes("one line only",),).toBe(0,);
  expect(countConsecutiveDupes(`${sixteen}\nother content here\n`,),).toBe(0,);
});

/**
 * Resource contract — every `withRepo` call owns exactly one OS temp
 * directory (`mkdtempSync`, so unique per test and per parallel run) holding
 * a private git repo, and removes it in `finally`: a failed assertion cannot
 * leak either. The tests share no process-global state, never change `cwd`,
 * and do not depend on one another's order.
 *
 * Git runs with repo-pointing env stripped and global/system config
 * disabled. Otherwise a host `GIT_DIR`/`GIT_WORK_TREE` (plausible under the
 * finalize hooks) redirects the fixture into the caller's repo, and a global
 * `commit.gpgsign = true` can block the fixture commit on a signer prompt.
 *
 * The two symlinks (`node_modules`, `src/cli`) point into the SHARED repo
 * and are used READ-ONLY: the fixture never writes through them, so
 * concurrent runs of this file cannot race each other or the real tree.
 * Every other resource is per-test and unique.
 */
function isolatedGitEnv() {
  const env = {};
  for (const [key, value,] of Object.entries(process.env,)) {
    if (value === undefined) { continue; }
    // Prefix-match rather than an allowlist: the caller can set a GIT_ var
    // this list never enumerates — `GIT_DIR`/`GIT_WORK_TREE` would redirect
    // the fixture into the caller's repo. Mirrors giwt's own isolated-git
    // env. Nothing here writes or redirects config: the fixture's author
    // comes from a one-shot `-c include.path`, never from a `git config`
    // write and never from an identity env var.
    if (key.startsWith("GIT_",)) { continue; }
    env[key] = value;
  }
  return env;
}

/** Run git inside the fixture repo, insulated from the host environment. */
function spawnGit(dir, args,) {
  return Bun.spawnSync(["git", ...args,], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    env: isolatedGitEnv(),
  },);
}

/**
 * Absolute path of the config that carries this repo's canonical commit
 * identity, resolved with a read-only rev-parse. It is INCLUDED one-shot
 * when the fixture commits, so the fixture author matches the repo's
 * identity without any config write.
 */
function hostConfigPath() {
  const repoRoot = join(import.meta.dir, "..", "..",);
  const common = spawnGit(repoRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir",],)
    .stdout.toString().trim();
  return join(common, "config",);
}

/** Run the gate against a throwaway repo, then remove it. */
function withRepo(fn,) {
  const dir = mkdtempSync(join(tmpdir(), "weave-damage-test-",),);
  const git = args => spawnGit(dir, args,);
  try {
    mkdirSync(join(dir, "scripts", "check",), { recursive: true, },);
    // The gate resolves its repo root from its own location, so the copy has
    // to sit at <repo>/scripts/check/ for PROJECT_ROOT to be the fixture. It
    // also imports the shared Optique wrapper, so `src/cli` and node_modules
    // are symlinked in — the scan only reads git paths, so these never affect
    // what the gate measures.
    const repoRoot = join(import.meta.dir, "..", "..",);
    copyFileSync(
      join(import.meta.dir, "weave-damage.mjs",),
      join(dir, "scripts", "check", "weave-damage.mjs",),
    );
    copyFileSync(
      join(import.meta.dir, "weave-damage-dprint.mjs",),
      join(dir, "scripts", "check", "weave-damage-dprint.mjs",),
    );
    mkdirSync(join(dir, "src",), { recursive: true, },);
    symlinkSync(join(repoRoot, "src", "cli",), join(dir, "src", "cli",), "dir",);
    symlinkSync(join(repoRoot, "node_modules",), join(dir, "node_modules",), "dir",);
    git(["init", "-q", ".",],);
    writeFileSync(join(dir, "tracked.ts",), "const base = 1;\n",);
    git(["add", "-A",],);
    // The fixture commit needs an author. Agents must not write git config
    // (`git config user.email …` persists for every later session) and must
    // not inject identity through the environment, so the commit reads this
    // repo's own identity through git's one-shot `-c include.path=…` and
    // overrides the two NON-identity keys a host config could break it with:
    // a signing prompt and a foreign hooks path. Nothing persists.
    git([
      "-c",
      `include.path=${hostConfigPath()}`,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "base",
    ],);
    fn(dir,);
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
}

function runGate(dir, { args = [], weaveBase = "HEAD", env: extraEnv = {}, } = {},) {
  const env = { ...isolatedGitEnv(), ...extraEnv, };
  if (weaveBase !== null) { env.WEAVE_BASE = weaveBase; }
  else { delete env.WEAVE_BASE; }
  const proc = Bun.spawnSync(["bun", "run", join(dir, "scripts", "check", "weave-damage.mjs",), ...args,], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    env,
  },);
  return {
    code: proc.exitCode,
    out: new TextDecoder().decode(proc.stdout,),
    err: new TextDecoder().decode(proc.stderr,),
  };
}

test("growth in a tracked file is reported and fails the gate", () => {
  withRepo((dir,) => {
    const file = join(dir, "tracked.ts",);
    writeFileSync(file, `${sixteen}\n${sixteen}\n`, { flag: "a", },);
    const { code, out, } = runGate(dir,);
    expect(out,).toContain("tracked.ts",);
    expect(code,).toBe(1,);
  },);
});

test("a new file is skipped, not scored against a zero baseline", () => {
  withRepo((dir,) => {
    // Identical repeat that WOULD trip the gate if it had a baseline. Staged,
    // because `git diff` never lists untracked paths — a rebase-resolved file
    // is tracked, which is the case this gate actually meets.
    writeFileSync(join(dir, "brand-new.ts",), `${sixteen}\n${sixteen}\n`,);
    spawnGit(dir, ["add", "brand-new.ts",],);
    const { code, out, } = runGate(dir,);
    expect(out,).toContain("1 new (no baseline)",);
    expect(out,).not.toContain("brand-new.ts",);
    expect(code,).toBe(0,);
  },);
});

// The gate runs on every branch now, so the base has to be DERIVED when no
// ref is named: the merge-base of HEAD and the root branch. Without a root
// branch to merge against there is no base, and the scan skips.
test("the base is derived from the root branch when no ref is named", () => {
  withRepo((dir,) => {
    // The root branch the scan merges against, and a branch forked from it.
    spawnGit(dir, ["branch", "dev",],);
    spawnGit(dir, ["checkout", "-q", "-b", "feature",],);
    writeFileSync(join(dir, "tracked.ts",), `${sixteen}\n${sixteen}\n`, { flag: "a", },);
    const { code, out, } = runGate(dir, { weaveBase: null, },);
    expect(out,).toContain("tracked.ts",);
    expect(code,).toBe(1,);
  },);
});

// Argv contract after the Optique migration: the positional ref, the
// WEAVE_BASE fallback, and the derived base the gate registry relies on
// (`checks["weave - damage scan"]` always runs the scan).
test("a positional ref drives the scan with no WEAVE_BASE set", () => {
  withRepo((dir,) => {
    writeFileSync(join(dir, "tracked.ts",), `${sixteen}\n${sixteen}\n`, { flag: "a", },);
    const { code, out, } = runGate(dir, { args: ["HEAD",], weaveBase: null, },);
    expect(out,).toContain("tracked.ts",);
    expect(code,).toBe(1,);
  },);
});

test("zero args with no WEAVE_BASE is a skipped no-op that exits 0", () => {
  withRepo((dir,) => {
    const { code, out, } = runGate(dir, { weaveBase: null, },);
    expect(out,).toContain("skipped (no base ref",);
    expect(code,).toBe(0,);
  },);
});

test("an undeclared flag is a parse error, not a base ref named --nope", () => {
  withRepo((dir,) => {
    const proc = Bun.spawnSync(
      ["bun", "run", join(dir, "scripts", "check", "weave-damage.mjs",), "--nope",],
      { cwd: dir, stdout: "pipe", stderr: "pipe", env: isolatedGitEnv(), },
    );
    expect(proc.exitCode,).toBe(1,);
    expect(new TextDecoder().decode(proc.stderr,),).toContain("--nope",);
  },);
});

// cwd-injected so git runs against the FIXTURE repo, not the importing
// worktree (the earlier version without `dir` diffed the real repo's
// non-existent tracked.ts and passed regardless of the fixture — a tautology).
test("hasDiffVsBase is false for content identical to the base", () => {
  withRepo((dir,) => {
    expect(hasDiffVsBase("HEAD", "tracked.ts", dir,),).toBe(false,);
  },);
});

test("hasDiffVsBase is true once the fixture diverges from its base", () => {
  withRepo((dir,) => {
    writeFileSync(join(dir, "tracked.ts",), "const base = 2;\n",);
    expect(hasDiffVsBase("HEAD", "tracked.ts", dir,),).toBe(true,);
  },);
});

// Advisory half of the rule, unit-tested against the FIXTURE repo (cwd
// injected): a dprint-flagged file whose content matches the base lands in
// the advisory set; a genuinely changed file does not.
test("advisoryDriftFiles splits drifting files by diff-vs-base", () => {
  withRepo((dir,) => {
    writeFileSync(join(dir, "changed.ts",), "const other = 2;\n",);
    spawnGit(dir, ["add", "changed.ts",],);
    const scanned = ["tracked.ts", "changed.ts",];
    const driftFiles = new Set(scanned,);
    const advisory = advisoryDriftFiles("HEAD", scanned, driftFiles, dir,);
    expect(advisory,).toEqual(["tracked.ts",],);
    expect(advisoryDriftFiles("HEAD", scanned, new Set(), dir,),).toEqual([],);
  },);
});

// End-to-end advisory: the file equals the weave base (content restored
// after HEAD moved on) so the status-based scan list includes it, the stub
// marks it, and the damage rule downgrades it to a naming advisory line.
// The stub must also announce itself on stderr and on the summary line.
test("stub drift on a base-identical file is advisory and the stub is loud", () => {
  withRepo((dir,) => {
    const baseSha = spawnGit(dir, ["rev-parse", "HEAD",],).stdout.toString().trim();
    writeFileSync(join(dir, "tracked.ts",), "const base = 2;\n",);
    spawnGit(dir, [
      "-c",
      `include.path=${hostConfigPath()}`,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-am",
      "head moves on",
    ],);
    writeFileSync(join(dir, "tracked.ts",), "const base = 1;\n",); // back to base
    const { code, out, err, } = runGate(dir, {
      weaveBase: baseSha,
      env: { WEAVE_DPRINT_STUB: "drift", },
    },);
    expect(code,).toBe(0,);
    expect(out,).toContain("drift (pre-existing)",);
    expect(out,).toContain("tracked.ts",);
    expect(out,).toContain("dprint STUBBED",);
    expect(err,).toContain("WEAVE_DPRINT_STUB=drift active",);
  },);
});

test("drift on a changed file is weave damage", () => {
  withRepo((dir,) => {
    writeFileSync(join(dir, "tracked.ts",), "const base = 2;\n",); // real diff
    const { code, out, } = runGate(dir, { env: { WEAVE_DPRINT_STUB: "drift", }, },);
    expect(code,).toBe(1,);
    expect(out,).toContain("formatting drift",);
  },);
});

test("a changed file without dupe growth stays clean (diff-vs-base rule)", () => {
  withRepo((dir,) => {
    writeFileSync(join(dir, "tracked.ts",), "const base = 2;\n",);
    const { code, out, } = runGate(dir,);
    expect(code,).toBe(0,);
    expect(out,).toContain("clean",);
  },);
});

// The 2026-11-29 false positive: the gate failed on pre-existing dprint
// drift in a file whose content matched the base (repo bookkeeping that
// predates the weave). The damage rule now requires a NON-EMPTY diff vs the
// base; a file with no diff never enters the scoring loop, and its drift —
// if dprint ever sees it — is only an advisory `drift (pre-existing)` line.
// Exercised end-to-end here: an untouched file (rewrite of identical bytes)
// is not listed by `git diff --name-only`, so the gate exits 0 clean.
test("an unchanged file is advisory-only and the gate stays clean", () => {
  withRepo((dir,) => {
    const file = join(dir, "tracked.ts",);
    writeFileSync(file, readFileSync(file, "utf8",),); // identical bytes
    const { code, out, } = runGate(dir,);
    expect(code,).toBe(0,);
    expect(out,).toContain("clean",);
    expect(out,).not.toContain("tracked.ts: ",);
  },);
});
