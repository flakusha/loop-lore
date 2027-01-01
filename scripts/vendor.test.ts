// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { pathToFileURL, } from "node:url";
import { parseManifest, selectSources, syncSources, type VendorSource, } from "./vendor.js";

// RESOURCE CONTRACT: every test owns a fresh temp root with its own local bare
// git remote; afterEach removes all roots. No shared state, no network, no
// sibling repo fetches. Tests call the exported helpers, not the CLI.
const roots: string[] = [];

const RESET_HINT = process.platform === "win32" ? "Remove-Item -Recurse -Force vendor\\demo" : "rm -rf vendor/demo";

afterEach(() => {
  for (const dir of roots.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args,], { cwd, stdout: "pipe", stderr: "pipe", },);
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ",)} failed: ${proc.stderr.toString().trim()}`,);
  }
  return proc.stdout.toString().trim();
}

function rawDiff(cwd: string, path: string,): string {
  const proc = Bun.spawnSync(["git", "diff", "--", path,], { cwd, stdout: "pipe", stderr: "pipe", },);
  if (proc.exitCode !== 0) {
    throw new Error(`git diff failed: ${proc.stderr.toString().trim()}`,);
  }
  return proc.stdout.toString();
}

interface Fixture {
  root: string;
  upstream: string;
  remote: string;
  source: VendorSource;
}

function fixture(label: string,): Fixture {
  const root = mkdtempSync(join(tmpdir(), `vendor-${label}-`,),);
  roots.push(root,);
  const upstream = join(root, "upstream",);
  mkdirSync(upstream,);
  git(upstream, "init", "-q",);
  git(upstream, "config", "user.email", "vendor@example.test",);
  git(upstream, "config", "user.name", "Vendor Test",);
  writeFileSync(join(upstream, "README.md",), "first\n",);
  writeFileSync(join(upstream, "OTHER.txt",), "other\n",);
  git(upstream, "add", ".",);
  git(upstream, "commit", "-qm", "first",);
  const rev = git(upstream, "rev-parse", "HEAD",);
  writeFileSync(join(upstream, "README.md",), "second\n",);
  git(upstream, "add", ".",);
  git(upstream, "commit", "-qm", "second",);
  const remote = join(root, "remote.git",);
  git(root, "clone", "--bare", "-q", upstream, remote,);
  return {
    root,
    upstream,
    remote,
    source: { name: "demo", url: pathToFileURL(remote,).href, rev, patches: [], prune: [], },
  };
}

function vendorDir(f: Fixture,): string {
  return join(f.root, "vendor", "demo",);
}
function read(f: Fixture, name: string,): string {
  return readFileSync(join(vendorDir(f,), name,), "utf8",);
}
function sync(f: Fixture, dryRun = false,) {
  return syncSources(f.root, [f.source,], dryRun,).sources[0]!;
}
function addPatch(f: Fixture, name: string, text: string,): void {
  const dir = join(f.root, "vendor_patches", "demo",);
  mkdirSync(dir, { recursive: true, },);
  writeFileSync(join(dir, name,), text,);
  f.source.patches.push(name,);
}

describe("vendor sync", () => {
  test("first sync clones and checks out the pinned SHA, not the remote tip", () => {
    const f = fixture("first",);
    const result = sync(f,);
    expect(result.status,).toBe("converged",);
    expect(git(vendorDir(f,), "rev-parse", "HEAD",),).toBe(f.source.rev,);
    expect(read(f, "README.md",),).toBe("first\n",);
  });

  test("second sync is a no-op with the remote removed", () => {
    const f = fixture("noop",);
    expect(sync(f,).status,).toBe("converged",);
    rmSync(f.remote, { recursive: true, force: true, },);
    expect(sync(f,).status,).toBe("converged",);
    expect(read(f, "README.md",),).toBe("first\n",);
  });

  test("wrong HEAD refuses with the reset hint and keeps local work", () => {
    const f = fixture("head",);
    expect(sync(f,).status,).toBe("converged",);
    writeFileSync(join(vendorDir(f,), "README.md",), "moved\n",);
    git(
      vendorDir(f,),
      "-c",
      "user.email=vendor@example.test",
      "-c",
      "user.name=Vendor Test",
      "commit",
      "-qam",
      "move",
    );
    const result = sync(f,);
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain(RESET_HINT,);
    expect(read(f, "README.md",),).toBe("moved\n",);
  });

  test("dirty tracked file refuses without discarding the edit", () => {
    const f = fixture("dirty",);
    expect(sync(f,).status,).toBe("converged",);
    writeFileSync(join(vendorDir(f,), "README.md",), "user edit\n",);
    const result = sync(f,);
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain("dirty tracked worktree",);
    expect(result.detail,).toContain(RESET_HINT,);
    expect(read(f, "README.md",),).toBe("user edit\n",);
  });

  test("staged tracked edit refuses with no unstaged change", () => {
    const f = fixture("staged",);
    expect(sync(f,).status,).toBe("converged",);
    writeFileSync(join(vendorDir(f,), "README.md",), "staged edit\n",);
    git(vendorDir(f,), "add", "README.md",);
    expect(git(vendorDir(f,), "diff", "--name-only",),).toBe("",);
    const result = sync(f,);
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain(RESET_HINT,);
    expect(read(f, "README.md",),).toBe("staged edit\n",);
  });

  test("non-git directory refuses", () => {
    const f = fixture("nongit",);
    mkdirSync(vendorDir(f,), { recursive: true, },);
    const result = sync(f,);
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain("not a git checkout",);
    expect(result.detail,).toContain(RESET_HINT,);
    expect(existsSync(join(vendorDir(f,), ".git",),),).toBe(false,);
  });

  test("patch applies once, then reverse-check skips it", () => {
    const f = fixture("patch",);
    writeFileSync(join(f.upstream, "README.md",), "first\n",);
    git(f.upstream, "add", "README.md",);
    writeFileSync(join(f.upstream, "README.md",), "patched\n",);
    addPatch(f, "0001-readme.patch", rawDiff(f.upstream, "README.md",),);
    const first = sync(f,);
    expect(first.status,).toBe("converged",);
    expect(first.detail,).toContain("applied 1",);
    expect(read(f, "README.md",),).toBe("patched\n",);
    const second = sync(f,);
    expect(second.status,).toBe("converged",);
    expect(second.detail,).toContain("already applied",);
    expect(read(f, "README.md",),).toBe("patched\n",);
  });

  test("unrelated tracked edit beside an applied patch refuses", () => {
    const f = fixture("extra-dirt",);
    writeFileSync(join(f.upstream, "README.md",), "first\n",);
    git(f.upstream, "add", "README.md",);
    writeFileSync(join(f.upstream, "README.md",), "patched\n",);
    addPatch(f, "0001-readme.patch", rawDiff(f.upstream, "README.md",),);
    expect(sync(f,).status,).toBe("converged",);
    writeFileSync(join(vendorDir(f,), "OTHER.txt",), "user edit\n",);
    const result = sync(f,);
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain("OTHER.txt",);
    expect(result.detail,).toContain(RESET_HINT,);
    expect(read(f, "OTHER.txt",),).toBe("user edit\n",);
  });

  test("a patch-created file is detected as applied on re-run", () => {
    const f = fixture("created",);
    writeFileSync(join(f.upstream, "created.txt",), "new file\n",);
    git(f.upstream, "add", "-N", "created.txt",);
    addPatch(f, "0001-create.patch", rawDiff(f.upstream, "created.txt",),);
    expect(sync(f,).status,).toBe("converged",);
    expect(read(f, "created.txt",),).toBe("new file\n",);
    expect(sync(f,).detail,).toContain("already applied",);
    expect(read(f, "created.txt",),).toBe("new file\n",);
  });

  test("missing patch file fails loudly before mutation", () => {
    const f = fixture("missing",);
    f.source.patches.push("0001-absent.patch",);
    expect(() => sync(f,)).toThrow("vendor demo: missing patch file vendor_patches/demo/0001-absent.patch",);
    expect(existsSync(vendorDir(f,),),).toBe(false,);
  });

  test("dry-run reports needs-sync and mutates nothing", () => {
    const f = fixture("dry",);
    const result = sync(f, true,);
    expect(result.status,).toBe("needs-sync",);
    expect(result.detail,).toContain("would clone",);
    expect(existsSync(vendorDir(f,),),).toBe(false,);
    expect(sync(f,).status,).toBe("converged",);
  });

  test("dry-run on a settled patchless source is converged and mutation-free", () => {
    const f = fixture("dry-settled",);
    expect(sync(f,).status,).toBe("converged",);
    const before = git(vendorDir(f,), "status", "--porcelain",);
    const dry = sync(f, true,);
    expect(dry.status,).toBe("converged",);
    expect(dry.detail,).toBe("clean at pin",);
    expect(git(vendorDir(f,), "status", "--porcelain",),).toBe(before,);
    expect(sync(f,).status,).toBe("converged",);
  });

  test("invalid manifest fields refuse by name", () => {
    const valid = [
      "[vendor.demo]",
      'url = "https://example.test/demo.git"',
      'rev = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
    ].join("\n",);
    expect(() => parseManifest(valid.replace("a".repeat(40,), "short",),)).toThrow("invalid vendor.demo.rev",);
    expect(() => parseManifest(`${valid}\npatches = ["../evil.patch"]`,)).toThrow("invalid vendor.demo.patches",);
    expect(() => parseManifest(`${valid}\nprune = ["a/b"]`,)).toThrow("invalid vendor.demo.prune",);
    expect(() =>
      parseManifest(
        '[vendor."../evil"]\nurl = "https://example.test/x"\nrev = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
      )
    )
      .toThrow("invalid vendor.../evil name",);
  });

  test("selectSources narrows to one named component and refuses unknown names", () => {
    const a: VendorSource = {
      name: "demo",
      url: "https://example.test/demo.git",
      rev: "a".repeat(40,),
      patches: [],
      prune: [],
    };
    const b: VendorSource = { ...a, name: "other", };
    expect(selectSources([a, b,],),).toEqual([a, b,],);
    expect(selectSources([a, b,], "other",),).toEqual([b,],);
    expect(() => selectSources([a, b,], "nope",)).toThrow(`unknown vendor "nope" (available: demo, other)`,);
  });
});

test("source without built still uses the git clone flow", () => {
  const f = fixture("still-clone",);
  expect(f.source.built,).toBeUndefined();
  expect(sync(f,).status,).toBe("converged",);
});
