// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import { MAX_VENDOR_BYTES, } from "./vendor-built.js";
import { type BuiltSelector, parseManifest, syncSources, type VendorBuiltIO, type VendorSource, } from "./vendor.js";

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
      os: "linux",
      arch: "x64",
      url: "https://example.test/release.zip",
      sha256,
      archive: "zip",
      files: [["prefix/bin/llama-server", "bin/llama-server",],],
    },
  };
}

function fakeIO(
  bytes: string | number,
  files: Record<string, string | number>,
): { io: VendorBuiltIO; downloads: string[]; unpacks: () => number } {
  const downloads: string[] = [];
  let unpacks = 0;
  return {
    downloads,
    unpacks: () => unpacks,
    io: {
      download(url, archive,) {
        downloads.push(url,);
        if (typeof bytes === "number") {
          writeFileSync(archive, "",);
          truncateSync(archive, bytes,);
        } else { writeFileSync(archive, bytes,); }
      },
      unpack(_archive, staging,) {
        unpacks++;
        for (const [path, value,] of Object.entries(files,)) {
          const target = join(staging, path,);
          mkdirSync(dirname(target,), { recursive: true, },);
          if (typeof value === "number") {
            writeFileSync(target, "",);
            truncateSync(target, value,);
          } else { writeFileSync(target, value,); }
        }
      },
    },
  };
}

describe("vendor prebuilt pins", () => {
  const head = [
    "[vendor.demo]",
    'url = "https://example.test/demo.git"',
    'rev = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
  ].join("\n",);
  const here: BuiltSelector = { platform: "linux", arch: "x64", };
  const sha = "b".repeat(64,);
  const url = (name: string,) => `https://example.test/${name}.tar.gz`;
  const files = 'files = [["llama-swap", "bin/llama-swap"]]';
  const pin = (extra: string[], os = "linux", arch = "x64",): string[] => [
    "[[vendor.demo.built]]",
    `os = "${os}"`,
    `arch = "${arch}"`,
    ...extra,
  ];
  const parse = (lines: string[], selector: BuiltSelector = here,) =>
    parseManifest(`${head}\n${lines.join("\n",)}\n`, selector,)[0]!;
  const table = (...lines: string[]) => parse(pin(lines,),).built!;

  test("parses built files, maps archive paths and infers the archive", () => {
    const built = table(
      'url = "https://example.test/llama-b1-bin.tar.gz"',
      `sha256 = "${sha}"`,
      'files = [["prefix/bin/llama-server", "bin/llama-server"], "lib64/"]',
    );
    expect(built.archive,).toBe("tar.gz",);
    expect(built.files,).toEqual([["prefix/bin/llama-server", "bin/llama-server",], ["lib64", "lib64",],],);
    expect(built.sha256,).toBe(sha,);
    expect(built.os,).toBe("linux",);
    expect(built.arch,).toBe("x64",);
  });

  test("invalid built fields name the field, never silently skipped", () => {
    expect(() => table('url = "http://example.test/x.zip"', `sha256 = "${sha}"`, 'files = ["x"]',))
      .toThrow("invalid vendor.demo.built[0].url",);
    expect(() => table('url = "https://example.test/x.zip"', 'sha256 = "short"', 'files = ["x"]',))
      .toThrow("invalid vendor.demo.built[0].sha256",);
    expect(() => table('url = "https://example.test/x.bin"', `sha256 = "${sha}"`, 'files = ["x"]',))
      .toThrow("invalid vendor.demo.built[0].archive",);
    expect(() => table('url = "https://example.test/x.zip"', `sha256 = "${sha}"`, 'files = ["../evil"]',))
      .toThrow("invalid vendor.demo.built[0].files",);
    expect(() => table('url = "https://example.test/x.zip"', `sha256 = "${sha}"`, 'files = ["C:/evil"]',))
      .toThrow("invalid vendor.demo.built[0].files",);
    expect(() => parse(["[vendor.demo.built]", 'url = "https://example.test/x.zip"', `sha256 = "${sha}"`, files,],))
      .toThrow("invalid vendor.demo.built: expected a non-empty array of built tables",);
  });

  test("invalid os, arch, backend and duplicate pins are indexed", () => {
    const valid = [`url = "${url("x",)}"`, `sha256 = "${sha}"`, files,];
    expect(() => parse(pin(valid, "amd64", "x64",),)).toThrow("invalid vendor.demo.built[0].os",);
    expect(() => parse(pin(valid, "linux", "amd64",),)).toThrow("invalid vendor.demo.built[0].arch",);
    expect(() => parse(pin([...valid, 'backend = "rocm"',],),)).toThrow(
      "invalid vendor.demo.built[0].backend",
    );
    expect(() => parse([...pin(valid,), ...pin(valid,),],))
      .toThrow("invalid vendor.demo.built[1].os: duplicate pin for linux/x64",);
    expect(() => parse([...pin(valid,), ...pin([...valid, 'backend = "cuda"',],),],))
      .toThrow("invalid vendor.demo.built[1].os: duplicate pin",);
  });

  test("selects the pin matching the injected os/arch", () => {
    const other = "d".repeat(64,);
    const entries = [
      ...pin([`url = "${url("linux",)}"`, `sha256 = "${sha}"`, files,], "linux", "x64",),
      ...pin([`url = "${url("darwin",)}"`, `sha256 = "${other}"`, files,], "darwin", "arm64",),
    ];
    const linux = parse(entries, here,);
    expect(linux.built!.sha256,).toBe(sha,);
    expect(linux.built!.url,).toContain("linux.tar.gz",);
    const darwin = parse(entries, { platform: "darwin", arch: "arm64", },);
    expect(darwin.built!.sha256,).toBe(other,);
    expect(darwin.built!.url,).toContain("darwin.tar.gz",);
  });

  test("explicit backend beats the platform default", () => {
    const cpu = "e".repeat(64,);
    const vulkan = "f".repeat(64,);
    const metal = "a".repeat(64,);
    const macCpu = "9".repeat(64,);
    const entries = [
      ...pin([`url = "${url("cpu",)}"`, `sha256 = "${cpu}"`, files, 'backend = "cpu"',], "linux", "x64",),
      ...pin([`url = "${url("vulkan",)}"`, `sha256 = "${vulkan}"`, files, 'backend = "vulkan"',], "linux", "x64",),
      ...pin([`url = "${url("metal",)}"`, `sha256 = "${metal}"`, files, 'backend = "metal"',], "darwin", "x64",),
      ...pin([`url = "${url("mac-cpu",)}"`, `sha256 = "${macCpu}"`, files, 'backend = "cpu"',], "darwin", "x64",),
    ];
    expect(parse(entries, here,).built!.sha256,).toBe(vulkan,);
    expect(parse(entries, { ...here, backend: "cpu", },).built!.sha256,).toBe(cpu,);
    expect(parse(entries, { platform: "darwin", arch: "x64", },).built!.sha256,).toBe(metal,);
    expect(parse(entries, { platform: "darwin", arch: "x64", backend: "cpu", },).built!.sha256,).toBe(macCpu,);
  });

  test("no-match fails loudly before any download", () => {
    const dir = root("nomatch",);
    const fake = fakeIO("x", {},);
    const entries = [
      ...pin([`url = "${url("linux",)}"`, `sha256 = "${sha}"`, files,], "linux", "x64",),
      ...pin([`url = "${url("arm",)}"`, `sha256 = "${"d".repeat(64,)}"`, files,], "linux", "arm64",),
    ];
    const selector: BuiltSelector = { platform: "win32", arch: "x64", backend: "cuda", };
    expect(() => parse(entries, selector,)).toThrow("vendor.demo.built: no pin for win32/x64 (backend cuda)",);
    expect(() => parse(entries, selector,)).toThrow("available: linux/x64, linux/arm64",);
    expect(() => parse(entries, selector,)).toThrow("bun run vendor:build",);
    expect(fake.downloads.length,).toBe(0,);
    expect(existsSync(join(dir, "vendor", "demo",),),).toBe(false,);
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

  test("syncs only the selected pin's URL and checksum", () => {
    const dir = root("stale",);
    const bytes = "selected";
    const selected = createHash("sha256",).update(bytes,).digest("hex",);
    const stale = "0".repeat(64,);
    const staleUrl = url("stale",);
    const selectedUrl = url("selected",);
    const source = parse([
      ...pin([`url = "${staleUrl}"`, `sha256 = "${stale}"`, files,], "linux", "x64",),
      ...pin([`url = "${selectedUrl}"`, `sha256 = "${selected}"`, files,], "darwin", "arm64",),
    ], { platform: "darwin", arch: "arm64", },);
    const fake = fakeIO(bytes, { "llama-swap": "binary\n", },);
    const result = syncSources(dir, [source,], false, fake.io,).sources[0]!;
    expect(result.status,).toBe("converged",);
    expect(fake.downloads,).toEqual([selectedUrl,],);
    expect(readFileSync(join(dir, "vendor", "demo", ".built-sha256",), "utf8",).trim(),).toBe(selected,);
    expect(result.binaryPath,).toBe("vendor/demo/bin/llama-swap",);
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
    expect(first.binaryPath,).toBe("vendor/demo/bin/llama-server",);
    expect(readFileSync(join(vendor, "bin", "llama-server",), "utf8",),).toBe("server\n",);
    expect(readFileSync(join(vendor, "lib64", "libggml.so",), "utf8",),).toBe("lib\n",);
    expect(readFileSync(join(vendor, ".built-sha256",), "utf8",).trim(),).toBe(source.built!.sha256,);
    expect(existsSync(join(vendor, ".git",),),).toBe(false,);
    const second = syncSources(dir, [source,], false, fake.io,).sources[0]!;
    expect(second.status,).toBe("converged",);
    expect(fake.downloads.length,).toBe(1,);
    expect(fake.unpacks(),).toBe(1,);
  });

  test("dry-run selects without download, unpack or mutation", () => {
    const dir = root("dry",);
    const otherUrl = url("other",);
    const selectedUrl = url("selected",);
    const source = parse([
      ...pin([`url = "${otherUrl}"`, `sha256 = "${"0".repeat(64,)}"`, files,], "linux", "x64",),
      ...pin([`url = "${selectedUrl}"`, `sha256 = "${sha}"`, files,], "darwin", "arm64",),
    ], { platform: "darwin", arch: "arm64", },);
    const fake = fakeIO("x", {},);
    const result = syncSources(dir, [source,], true, fake.io,).sources[0]!;
    expect(result.status,).toBe("needs-sync",);
    expect(result.detail,).toContain(selectedUrl,);
    expect(result.detail,).not.toContain(otherUrl,);
    expect(result.binaryPath,).toBe("vendor/demo/bin/llama-swap",);
    expect(fake.downloads.length,).toBe(0,);
    expect(fake.unpacks(),).toBe(0,);
    expect(existsSync(join(dir, "vendor", "demo",),),).toBe(false,);
  });

  test("refuses an oversize archive before extraction", () => {
    const dir = root("big-archive",);
    const fake = fakeIO(MAX_VENDOR_BYTES + 1, { "prefix/bin/llama-server": "server\n", },);
    const result = syncSources(dir, [builtSource("0".repeat(64,),),], false, fake.io,).sources[0]!;
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain("too large",);
    expect(fake.unpacks(),).toBe(0,);
    expect(existsSync(join(dir, "vendor", "demo",),),).toBe(false,);
  });

  test("refuses an oversize member without installing it", () => {
    const dir = root("big-member",);
    const bytes = "archive";
    const source = builtSource(createHash("sha256",).update(bytes,).digest("hex",),);
    const fake = fakeIO(bytes, { "prefix/bin/llama-server": MAX_VENDOR_BYTES + 1, },);
    const result = syncSources(dir, [source,], false, fake.io,).sources[0]!;
    expect(result.status,).toBe("refused",);
    expect(result.detail,).toContain("too large",);
    expect(existsSync(join(dir, "vendor", "demo", ".built-sha256",),),).toBe(false,);
    expect(existsSync(join(dir, "vendor", "demo", "bin", "llama-server",),),).toBe(false,);
  });

  test("a mid-copy failure leaves the prior install intact", () => {
    const dir = root("rollback",);
    const vendor = join(dir, "vendor", "demo",);
    const first = "first";
    const firstSource = builtSource(createHash("sha256",).update(first,).digest("hex",),);
    const firstResult = syncSources(
      dir,
      [firstSource,],
      false,
      fakeIO(first, { "prefix/bin/llama-server": "v1\n", },).io,
    ).sources[0]!;
    expect(firstResult.status,).toBe("converged",);
    expect(readFileSync(join(vendor, "bin", "llama-server",), "utf8",),).toBe("v1\n",);

    const second = "second";
    const secondSha = createHash("sha256",).update(second,).digest("hex",);
    const secondSource = builtSource(secondSha,);
    const secondResult = syncSources(
      dir,
      [secondSource,],
      false,
      fakeIO(second, { "prefix/bin/llama-server": "v2\n", },).io,
    ).sources[0]!;
    expect(secondResult.status,).toBe("converged",);
    expect(readFileSync(join(vendor, "bin", "llama-server",), "utf8",),).toBe("v2\n",);

    const broken = builtSource(createHash("sha256",).update("third",).digest("hex",),);
    broken.built!.files.push(["prefix/lib/extra", "lib/extra",],);
    const fake = fakeIO("third", { "prefix/bin/llama-server": "v3\n", },);
    expect(() => syncSources(dir, [broken,], false, fake.io,)).toThrow(/missing from archive/,);
    expect(readFileSync(join(vendor, "bin", "llama-server",), "utf8",),).toBe("v2\n",);
    expect(readFileSync(join(vendor, ".built-sha256",), "utf8",).trim(),).toBe(secondSha,);
  });
});
