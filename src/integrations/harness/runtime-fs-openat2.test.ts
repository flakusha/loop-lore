// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * openat2(RESOLVE_BENEATH) cover for the fs bridges: the hardened open serves
 * relative inside links, the kernel refuses escapes at the open call, and
 * every fallback (absolute inside links, oversized reads, forced fallback)
 * still lands on the descriptor-bound recheck or an exact legacy refusal.
 * Includes the atomic rename-swap variant of the symlink race.
 *
 * Resource contract (parallel-safe): every test owns fresh mkdtemp sandboxes
 * under .tmp/, removed in afterEach. No ports, no subprocess, no shared state.
 * The beneath-availability seam is reset after each case.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, } from "node:path";
import { beneathTarget, setBeneathAvailableForTests, } from "./fs-openat2";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { readSandboxedText, writeSandboxedText, } from "./runtime";

/** Scratch parent under .tmp/ (same convention as sibling suites). */
const TMP_ROOT = ".tmp/harness-fs-openat2";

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
  setBeneathAvailableForTests(null,);
  while (dirs.length > 0) { rmSync(dirs.pop() ?? "", { recursive: true, force: true, },); }
},);

/** Genuine scheduler yield, not a wall-clock wait. */
async function tick(): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  await promise;
}

/**
 * Atomically swap `name` between two targets via rename: each rename is one
 * syscall, so readers see inside, outside, or briefly missing — never a
 * half-written link. `spare`/`tmp` must start as `outsideTarget`/`absent`.
 */
async function flipRenameUntil(
  name: string,
  spare: string,
  tmp: string,
  stop: () => boolean,
): Promise<number> {
  let flips = 0;
  while (!stop()) {
    renameSync(name, tmp,);
    renameSync(spare, name,);
    renameSync(tmp, spare,);
    flips += 1;
    await tick();
  }

  return flips;
}

describe("beneathTarget", () => {
  it("splits an inside target into root plus relative leaf", async () => {
    const root = sandbox();
    const target = await beneathTarget(root, join(root, "sub", "note.txt",),);
    expect(target,).toEqual({ rootReal: root, rel: join("sub", "note.txt",), },);
  });

  it("returns null for the root itself and for outside targets", async () => {
    const root = sandbox();
    const outside = sandbox();
    await expect(beneathTarget(root, root,),).resolves.toBeNull();
    await expect(beneathTarget(root, join(outside, "v.txt",),),).resolves.toBeNull();
  });
});

describe("fs bridge hardened open (openat2)", () => {
  it("reads through relative and absolute inside links", async () => {
    const root = sandbox();
    writeFileSync(join(root, "public.txt",), "public",);
    symlinkSync("public.txt", join(root, "rel.txt",),);
    symlinkSync(join(root, "public.txt",), join(root, "abs.txt",),);
    await expect(readSandboxedText(root, "rel.txt",),).resolves.toBe("public",);
    await expect(readSandboxedText(root, "abs.txt",),).resolves.toBe("public",);
  });

  it("refuses escape links and traversals on read", async () => {
    const root = sandbox();
    const outside = sandbox();
    writeFileSync(join(outside, "v.txt",), "s3cret",);
    symlinkSync(join(outside, "v.txt",), join(root, "evil-abs.txt",),);
    symlinkSync(relative(root, join(outside, "v.txt",),), join(root, "evil-rel.txt",),);
    mkdirSync(join(root, "sub",),);
    symlinkSync(outside, join(root, "sub", "evil-dir",),);
    await expect(readSandboxedText(root, "evil-abs.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await expect(readSandboxedText(root, "evil-rel.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await expect(readSandboxedText(root, "sub/evil-dir/v.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await expect(readSandboxedText(root, "../v.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
  });

  it("refuses a secret file reached through an inside link", async () => {
    const root = sandbox();
    writeFileSync(join(root, ".env",), "s3cret",);
    symlinkSync(".env", join(root, "l.txt",),);
    await expect(readSandboxedText(root, "l.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
  });

  it("writes through an inside link and creates new files", async () => {
    const root = sandbox();
    writeFileSync(join(root, "note.txt",), "hello",);
    symlinkSync("note.txt", join(root, "slot.txt",),);
    await writeSandboxedText(root, "slot.txt", "edited",);
    expect(readFileSync(join(root, "note.txt",), "utf8",),).toBe("edited",);
    await writeSandboxedText(root, "fresh.txt", "new",);
    expect(readFileSync(join(root, "fresh.txt",), "utf8",),).toBe("new",);
  });

  it("refuses escape writes without touching the victim", async () => {
    const root = sandbox();
    const outside = sandbox();
    writeFileSync(join(outside, "v.txt",), "s3cret",);
    symlinkSync(join(outside, "v.txt",), join(root, "slot.txt",),);
    await expect(writeSandboxedText(root, "slot.txt", "pwned",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(readFileSync(join(outside, "v.txt",), "utf8",),).toBe("s3cret",);
    expect(readdirSync(outside,).sort(),).toEqual(["v.txt",],);
  });

  it("refuses dangling links without creating anything", async () => {
    const root = sandbox();
    symlinkSync(join(root, "missing.txt",), join(root, "ghost.txt",),);
    await expect(readSandboxedText(root, "ghost.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await expect(writeSandboxedText(root, "ghost.txt", "x",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(readdirSync(root,).sort(),).toEqual(["ghost.txt",],);
  });

  it("refuses oversized reads with the legacy limit message", async () => {
    const root = sandbox();
    await writeSandboxedText(root, "big.txt", `${"x".repeat(1024 * 1024 + 10,)}`,);
    await expect(readSandboxedText(root, "big.txt",),).rejects.toThrow(/over the .* limit/,);
  });

  it("never serves outside content through a rename-swapped link", async () => {
    const root = sandbox();
    const outside = sandbox();
    writeFileSync(join(root, "public.txt",), "public",);
    writeFileSync(join(outside, "v.txt",), "s3cret",);
    const name = join(root, "flicker.txt",);
    const spare = join(root, "spare.txt",);
    const tmp = join(root, "tmp.txt",);
    symlinkSync(relative(root, join(root, "public.txt",),), name,);
    symlinkSync(relative(root, join(outside, "v.txt",),), spare,);

    let stop = false;
    const flipping = flipRenameUntil(name, spare, tmp, () => stop,);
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

  it("never writes outside the root through a rename-swapped link", async () => {
    const root = sandbox();
    const outside = sandbox();
    writeFileSync(join(root, "note.txt",), "hello",);
    writeFileSync(join(outside, "v.txt",), "s3cret",);
    const name = join(root, "slot.txt",);
    const spare = join(root, "spare.txt",);
    const tmp = join(root, "tmp.txt",);
    symlinkSync(relative(root, join(root, "note.txt",),), name,);
    symlinkSync(relative(root, join(outside, "v.txt",),), spare,);

    let stop = false;
    const flipping = flipRenameUntil(name, spare, tmp, () => stop,);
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
    expect(readFileSync(join(outside, "v.txt",), "utf8",),).toBe("s3cret",);
    expect(readdirSync(outside,).sort(),).toEqual(["v.txt",],);
  });

  it("serves and refuses identically with the hardened path forced off", async () => {
    const root = sandbox();
    const outside = sandbox();
    writeFileSync(join(root, "public.txt",), "public",);
    writeFileSync(join(outside, "v.txt",), "s3cret",);
    symlinkSync(join(outside, "v.txt",), join(root, "evil.txt",),);
    setBeneathAvailableForTests(false,);
    await expect(readSandboxedText(root, "public.txt",),).resolves.toBe("public",);
    await expect(readSandboxedText(root, "evil.txt",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    await writeSandboxedText(root, "fresh.txt", "new",);
    expect(readFileSync(join(root, "fresh.txt",), "utf8",),).toBe("new",);
    await expect(writeSandboxedText(root, "evil.txt", "pwned",),).rejects.toBeInstanceOf(JsonRpcRequestError,);
    expect(readFileSync(join(outside, "v.txt",), "utf8",),).toBe("s3cret",);
  });
});

describe("fs bridge non-text refusal", () => {
  /** A latin1 byte is not valid UTF-8; a NUL byte never appears in text. */
  const nonText: Array<[string, Buffer,]> = [
    ["latin1 byte", Buffer.from([0x61, 0x0d, 0x0a, 0xe9, 0x0d, 0x0a,],),],
    ["NUL byte", Buffer.from([0x61, 0x00, 0x62,],),],
  ];

  for (const [label, bytes,] of nonText) {
    it(`refuses a ${label} through the hardened and the legacy path`, async () => {
      const root = sandbox();
      writeFileSync(join(root, "blob.bin",), bytes,);

      setBeneathAvailableForTests(true,);
      await expect(readSandboxedText(root, "blob.bin",),).rejects.toThrow(/is not UTF-8 text/,);
      setBeneathAvailableForTests(false,);
      await expect(readSandboxedText(root, "blob.bin",),).rejects.toThrow(/is not UTF-8 text/,);
    });
  }

  it("still serves a BOM + CRLF UTF-8 file unchanged", async () => {
    const root = sandbox();
    const text = "\uFEFFone\r\ntwo\r\n";
    writeFileSync(join(root, "crlf.txt",), text, "utf8",);

    setBeneathAvailableForTests(true,);
    await expect(readSandboxedText(root, "crlf.txt",),).resolves.toBe(text,);
    setBeneathAvailableForTests(false,);
    await expect(readSandboxedText(root, "crlf.txt",),).resolves.toBe(text,);
  });
});
