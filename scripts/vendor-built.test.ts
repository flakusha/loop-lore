// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import { parseManifest, syncSources, type VendorBuiltIO, type VendorSource, } from "./vendor.js";

// Each test owns a temp root; downloads/unpacks are injected. No network, no git.
const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

function root(label: string,): string {
  const dir = mkdtempSync(join(tmpdir(), `vendor-built-${label}-`,),);
  roots.push(dir,);
  return dir;
}

function builtSource(sha256: string,): VendorSource {
  return {
    name: "demo",
    url: "https://example.test/demo.git",
    rev: "a".repeat(40,),
    patches: [],
    prune: [],
    built: {
      url: "https://example.test/release.zip",
      sha256,
      archive: "zip",
      files: [["prefix/bin/llama-server", "bin/llama-server",],],
    },
  };
}

function fakeIO(
  bytes: string,
  files: Record<string, string>,
): { io: VendorBuiltIO; downloads: string[]; unpacks: () => number } {
  const downloads: string[] = [];
  let unpacks = 0;
  return {
    downloads,
    unpacks: () => unpacks,
    io: {
      download(url, archive,) {
        downloads.push(url,);
        writeFileSync(archive, bytes,);
      },
      unpack(_archive, staging,) {
        unpacks++;
        for (const [path, text,] of Object.entries(files,)) {
          const target = join(staging, path,);
          mkdirSync(dirname(target,), { recursive: true, },);
          writeFileSync(target, text,);
        }
      },
    },
  };
}

describe("vendor prebuilt download", () => {
  const head = [
    "[vendor.demo]",
    'url = "https://example.test/demo.git"',
    'rev = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
    "[vendor.demo.built]",
  ].join("\n",);
  const table = (...lines: string[]) => parseManifest(`${head}\n${lines.join("\n",)}\n`,)[0]!.built!;
  const sha = "b".repeat(64,);

  test("parses built files, maps archive paths and infers the archive", () => {
    const built = table(
      'url = "https://example.test/llama-b1-bin.tar.gz"',
      `sha256 = "${sha}"`,
      'files = [["prefix/bin/llama-server", "bin/llama-server"], "lib64/"]',
    );
    expect(built.archive,).toBe("tar.gz",);
    expect(built.files,).toEqual([["prefix/bin/llama-server", "bin/llama-server",], ["lib64", "lib64",],],);
    expect(built.sha256,).toBe(sha,);
  });

  test("invalid built fields name the field, never silently skipped", () => {
    expect(() => table('url = "http://example.test/x.zip"', `sha256 = "${sha}"`, 'files = ["x"]',))
      .toThrow("invalid vendor.demo.built.url",);
    expect(() => table('url = "https://example.test/x.zip"', 'sha256 = "short"', 'files = ["x"]',))
      .toThrow("invalid vendor.demo.built.sha256",);
    expect(() => table('url = "https://example.test/x.bin"', `sha256 = "${sha}"`, 'files = ["x"]',))
      .toThrow("invalid vendor.demo.built.archive",);
    expect(() => table('url = "https://example.test/x.zip"', `sha256 = "${sha}"`, 'files = ["../evil"]',))
      .toThrow("invalid vendor.demo.built.files",);
    expect(() => table('url = "https://example.test/x.zip"', `sha256 = "${sha}"`, 'files = ["C:/evil"]',))
      .toThrow("invalid vendor.demo.built.files",);
  });

  test("checksum mismatch refuses before extraction", () => {
    const dir = root("bad",);
    const fake = fakeIO("bad", { "bin/llama-server": "x", },);
    const result = syncSources(dir, [builtSource("0".repeat(64,),),], false, fake.io,).sources[0]!;
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain("sha256 mismatch",);
    expect(fake.unpacks(),).toBe(0,);
    expect(existsSync(join(dir, "vendor", "demo",),),).toBe(false,);
  });

  test("downloads, extracts only declared files, and re-sync is a no-op", () => {
    const dir = root("ok",);
    const bytes = "archive";
    const source = builtSource(createHash("sha256",).update(bytes,).digest("hex",),);
    source.built!.files.push(["prefix/lib64/", "lib64/",],);
    const fake = fakeIO(bytes, {
      "prefix/bin/llama-server": "server\n",
      "prefix/lib64/libggml.so": "lib\n",
    },);
    const vendor = join(dir, "vendor", "demo",);
    const first = syncSources(dir, [source,], false, fake.io,).sources[0]!;
    expect(first.status,).toBe("converged",);
    expect(readFileSync(join(vendor, "bin", "llama-server",), "utf8",),).toBe("server\n",);
    expect(readFileSync(join(vendor, "lib64", "libggml.so",), "utf8",),).toBe("lib\n",);
    expect(readFileSync(join(vendor, ".built-sha256",), "utf8",).trim(),).toBe(source.built!.sha256,);
    expect(existsSync(join(vendor, ".git",),),).toBe(false,);
    const second = syncSources(dir, [source,], false, fake.io,).sources[0]!;
    expect(second.status,).toBe("converged",);
    expect(fake.downloads.length,).toBe(1,);
    expect(fake.unpacks(),).toBe(1,);
  });

  test("dry-run plans download and extract with no mutation", () => {
    const dir = root("dry",);
    const fake = fakeIO("x", {},);
    const result = syncSources(dir, [builtSource("c".repeat(64,),),], true, fake.io,).sources[0]!;
    expect(result.status,).toBe("needs-sync",);
    expect(result.detail,).toContain("would download",);
    expect(result.detail,).toContain("1 file(s)",);
    expect(fake.downloads.length,).toBe(0,);
    expect(fake.unpacks(),).toBe(0,);
    expect(existsSync(join(dir, "vendor", "demo",),),).toBe(false,);
  });
});
