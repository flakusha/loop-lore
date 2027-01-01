// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkGiwtPinCoherence,
  extractLockGiwtCommit,
  parseInstalledBunTag,
} from "./giwt-pin-check.mjs";

test("extractLockGiwtCommit extracts commit from bun.lock giwt entry", () => {
  const lockText = `
    "giwt": ["giwt@github:flakusha/giwt#277c2d9", { "bin": { "giwt": "src/cli.ts" } }, "flakusha-giwt-277c2d9", "sha512-abc=="],
`;
  expect(extractLockGiwtCommit(lockText,),).toBe("277c2d9",);
});

test("extractLockGiwtCommit returns null when giwt entry missing", () => {
  expect(extractLockGiwtCommit('{\n  "other": "x"\n}',),).toBeNull();
});

test("parseInstalledBunTag parses valid tag", () => {
  expect(parseInstalledBunTag("flakusha-giwt-277c2d9\n",),).toEqual({
    commit: "277c2d9",
    raw: "flakusha-giwt-277c2d9",
  },);
});

test("parseInstalledBunTag rejects invalid tag", () => {
  const out = parseInstalledBunTag("something-else",);
  expect(out.commit,).toBeNull();
  expect(out.raw,).toBe("something-else",);
});

test("checkGiwtPinCoherence: match passes", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "giwt-pin-test-",),);
  try {
    const lockPath = path.join(dir, "bun.lock",);
    const nmGiwt = path.join(dir, "node_modules", "giwt",);
    mkdirSync(nmGiwt, { recursive: true, },);
    writeFileSync(
      lockPath,
      '"giwt": ["giwt@github:flakusha/giwt#277c2d9", {}, "flakusha-giwt-277c2d9", "sha512-x=="],\n',
      "utf8",
    );
    writeFileSync(path.join(nmGiwt, ".bun-tag",), "flakusha-giwt-277c2d9\n", "utf8",);
    const res = checkGiwtPinCoherence({
      lockPath,
      nodeModulesGiwtDir: nmGiwt,
      bunTagPath: path.join(nmGiwt, ".bun-tag",),
      localGiwtDir: path.join(dir, "no-such-local-giwt",),
      includeLocalInfo: false,
    },);
    expect(res.ok,).toBe(true,);
    expect(res.lockCommit,).toBe("277c2d9",);
    expect(res.installedCommit,).toBe("277c2d9",);
    expect(res.errors,).toHaveLength(0,);
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
});

test("checkGiwtPinCoherence: mismatch fails with actionable messages", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "giwt-pin-test-",),);
  try {
    const lockPath = path.join(dir, "bun.lock",);
    const nmGiwt = path.join(dir, "node_modules", "giwt",);
    mkdirSync(nmGiwt, { recursive: true, },);
    writeFileSync(
      lockPath,
      '"giwt": ["giwt@github:flakusha/giwt#277c2d9", {}, "flakusha-giwt-277c2d9", "sha512-x=="],\n',
      "utf8",
    );
    writeFileSync(path.join(nmGiwt, ".bun-tag",), "flakusha-giwt-aaaaaaaa\n", "utf8",);
    const res = checkGiwtPinCoherence({
      lockPath,
      nodeModulesGiwtDir: nmGiwt,
      bunTagPath: path.join(nmGiwt, ".bun-tag",),
      localGiwtDir: path.join(dir, "no-such-local-giwt",),
      includeLocalInfo: false,
    },);
    expect(res.ok,).toBe(false,);
    expect(res.errors.join("\n",),).toContain("MISMATCH",);
    expect(res.errors.join("\n",),).toContain("277c2d9",);
    expect(res.errors.join("\n",),).toContain("aaaaaaaa",);
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
});

test("checkGiwtPinCoherence: missing node_modules/giwt => install needed", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "giwt-pin-test-",),);
  try {
    const lockPath = path.join(dir, "bun.lock",);
    writeFileSync(
      lockPath,
      '"giwt": ["giwt@github:flakusha/giwt#277c2d9", {}, "flakusha-giwt-277c2d9", "sha512-x=="],\n',
      "utf8",
    );
    const res = checkGiwtPinCoherence({
      lockPath,
      nodeModulesGiwtDir: path.join(dir, "node_modules", "giwt",),
      bunTagPath: path.join(dir, "node_modules", "giwt", ".bun-tag",),
      localGiwtDir: path.join(dir, "no-such-local-giwt",),
      includeLocalInfo: false,
    },);
    expect(res.ok,).toBe(false,);
    expect(res.errors.join("\n",),).toContain("install needed",);
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
});

test("checkGiwtPinCoherence: missing .bun-tag => cannot confirm (nonzero)", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "giwt-pin-test-",),);
  try {
    const lockPath = path.join(dir, "bun.lock",);
    const nmGiwt = path.join(dir, "node_modules", "giwt",);
    mkdirSync(nmGiwt, { recursive: true, },);
    writeFileSync(
      lockPath,
      '"giwt": ["giwt@github:flakusha/giwt#277c2d9", {}, "flakusha-giwt-277c2d9", "sha512-x=="],\n',
      "utf8",
    );
    // no .bun-tag written
    const res = checkGiwtPinCoherence({
      lockPath,
      nodeModulesGiwtDir: nmGiwt,
      bunTagPath: path.join(nmGiwt, ".bun-tag",),
      localGiwtDir: path.join(dir, "no-such-local-giwt",),
      includeLocalInfo: false,
    },);
    expect(res.ok,).toBe(false,);
    expect(res.errors.join("\n",),).toContain("cannot confirm",);
  } finally {
    rmSync(dir, { recursive: true, force: true, },);
  }
});
