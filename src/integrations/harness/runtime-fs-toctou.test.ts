// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors:

/**
 * TOCTOU race cover for the fs bridges
 * (BUG-harness-fs-bridge-secret-recheck-toctou): a symlink inside the sandbox
 * root flips between a benign file and a secret file outside the root while
 * the bridge reads/writes through it. The descriptor-bound post-open recheck
 * fails closed on every losing draw — the secret content is never served and
 * the secret file never gains content.
 *
 * Resource contract (parallel-safe): every test owns fresh mkdtemp sandboxes
 * under .tmp/, removed in afterEach. No ports, no subprocess, no shared state.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, } from "node:path";
import { setBeneathAvailableForTests, } from "./fs-openat2";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { readSandboxedText, writeSandboxedText, } from "./runtime";

/** Scratch parent under .tmp/ (same convention as sibling tests). */
const TMP_ROOT = ".tmp/harness-fs-toctou";

/** Sandboxes created by the current test; removed after each. */
const dirs: string[] = [];

/** Create a fresh per-test sandbox root (absolute: symlink targets are verbatim). */
function sandbox(): string {
  mkdirSync(TMP_ROOT, { recursive: true, },);
  const dir = resolve(mkdtempSync(join(TMP_ROOT, "case-",),),);
  dirs.push(dir,);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) { rmSync(dirs.pop() ?? "", { recursive: true, force: true, },); }
},);

/**
 * Flip `link` between `a` and `b` until `stop()` — yielding every lap so the
 * bridged reads/writes under test interleave with the swaps, exercising the
 * old check-then-open window on every iteration.
 * @param link - the symlink to flip
 * @param a - the first flip target
 * @param b - the second flip target
 * @param stop - ends the loop when true
 * @returns the number of swaps performed (proves the race actually ran).
 */
async function flipUntil(link: string, a: string, b: string, stop: () => boolean,): Promise<number> {
  let flips = 0;
  while (!stop()) {
    try {
      unlinkSync(link,);
    } catch { /* absent mid-swap — the bridge must still fail closed */ }

    symlinkSync(flips % 2 === 0 ? a : b, link,);
    flips += 1;
    // Genuine scheduler yield, not a wall-clock wait: the interleaving under
    // test IS the platform scheduler; setImmediate binds no duration.
    const { promise, resolve, } = Promise.withResolvers<void>();
    setImmediate(resolve,);
    await promise;
  }

  return flips;
}

describe("fs bridge symlink race (TOCTOU)", () => {
  it("never serves outside content through a flipping symlink", async () => {
    const root = sandbox();
    const outside = sandbox();
    const inside = join(root, "public.txt",);
    writeFileSync(inside, "public",);
    const secret = join(outside, "env.yaml",);
    writeFileSync(secret, "s3cret",);
    const link = join(root, "flicker.txt",);
    symlinkSync(inside, link,);

    let stop = false;
    const flipping = flipUntil(link, inside, secret, () => stop,);
    try {
      for (let n = 0; n < 200; n += 1) {
        try {
          const text = await readSandboxedText(root, "flicker.txt",);
          expect(text,).toBe("public",);
        } catch (error) {
          expect(error,).toBeInstanceOf(JsonRpcRequestError,);
        }
      }
    } finally {
      stop = true;
    }

    expect(await flipping,).toBeGreaterThan(0,);
  });

  it("never writes outside the root through a flipping symlink", async () => {
    const root = sandbox();
    const outside = sandbox();
    const inside = join(root, "note.txt",);
    writeFileSync(inside, "hello",);
    const victim = join(outside, "env.yaml",);
    writeFileSync(victim, "s3cret",);
    const link = join(root, "slot.txt",);
    symlinkSync(inside, link,);

    let stop = false;
    const flipping = flipUntil(link, inside, victim, () => stop,);
    try {
      for (let n = 0; n < 200; n += 1) {
        try {
          await writeSandboxedText(root, "slot.txt", `try-${n}`,);
        } catch (error) {
          expect(error,).toBeInstanceOf(JsonRpcRequestError,);
        }
      }
    } finally {
      stop = true;
    }

    expect(await flipping,).toBeGreaterThan(0,);
    expect(readFileSync(victim, "utf8",),).toBe("s3cret",);
    expect(readdirSync(outside,).sort(),).toEqual(["env.yaml",],);
  });

  it("refuses dangling links without creating anything", async () => {
    const root = sandbox();
    const link = join(root, "ghost.txt",);
    symlinkSync(join(root, "missing.txt",), link,);
    await expect(readSandboxedText(root, "ghost.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await expect(writeSandboxedText(root, "ghost.txt", "x",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(readdirSync(root,).sort(),).toEqual(["ghost.txt",],);
  });

  it("refuses relative dangling links on both open paths without creating targets", async () => {
    const root = sandbox();
    symlinkSync("missing-relative.txt", join(root, "ghost-rel.txt",),);

    await expect(writeSandboxedText(root, "ghost-rel.txt", "x",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(existsSync(join(root, "missing-relative.txt",),),).toBe(false,);

    setBeneathAvailableForTests(false,);
    try {
      await expect(writeSandboxedText(root, "ghost-rel.txt", "x",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    } finally {
      setBeneathAvailableForTests(null,);
    }

    expect(readdirSync(root,).sort(),).toEqual(["ghost-rel.txt",],);
  });

  it("refuses a planted link whose live target is a secret file", async () => {
    const root = sandbox();
    const secret = join(root, "env.yaml",);
    writeFileSync(secret, "s3cret",);
    symlinkSync(secret, join(root, "link",),);

    await expect(readSandboxedText(root, "link",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await expect(writeSandboxedText(root, "link", "agent-text",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(readFileSync(secret, "utf8",),).toBe("s3cret",);
  });

  it("refuses a planted link whose live target escapes the root", async () => {
    const root = sandbox();
    const outside = sandbox();
    const missing = join(outside, "missing.txt",);
    symlinkSync(missing, join(root, "link",),);

    await expect(writeSandboxedText(root, "link", "agent-text",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(existsSync(missing,),).toBe(false,);
  });
});
