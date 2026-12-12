// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Contract tests for config filesystem lookup helpers (tmpdir-backed). */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { domainConfigsDir, explicitConfigFile, findConfigFile, firstExisting, isNetworkFilesystem, } from "./fs";

const cleanup: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ll-config-fs-",),);
  cleanup.push(dir,);
  return dir;
}

function withLoopLoreConfig(value: string | undefined,): () => void {
  const prev = process.env.LOOP_LORE_CONFIG;
  if (value === undefined) { delete process.env.LOOP_LORE_CONFIG; }
  else { process.env.LOOP_LORE_CONFIG = value; }
  return () => {
    if (prev === undefined) { delete process.env.LOOP_LORE_CONFIG; }
    else { process.env.LOOP_LORE_CONFIG = prev; }
  };
}

afterEach(() => {
  for (const dir of cleanup.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

describe("isNetworkFilesystem", () => {
  test("local tmp paths are not network filesystems", () => {
    expect(isNetworkFilesystem(tempRoot(),),).toBe(false,);
  });

  test("known network mount prefixes are detected", () => {
    expect(isNetworkFilesystem("/net/server/share/config",),).toBe(true,);
  });
});

describe("firstExisting", () => {
  test("returns the first path that exists, else null", () => {
    const dir = tempRoot();
    const present = path.join(dir, "a.yaml",);
    writeFileSync(present, "server: {}\n",);
    const missing = path.join(dir, "missing.yaml",);

    expect(firstExisting([missing, present,],),).toBe(present,);
    expect(firstExisting([missing, path.join(dir, "b.yaml",),],),).toBeNull();
    expect(firstExisting([],),).toBeNull();
  });
});

describe("findConfigFile", () => {
  test("finds a config at the cwd root and reports its extension", () => {
    const dir = tempRoot();
    const configPath = path.join(dir, "loop-lore.yaml",);
    writeFileSync(configPath, "server: {}\n",);

    expect(findConfigFile(dir, ["loop-lore.yaml",],),).toEqual({ path: configPath, ext: "yaml", },);
  });

  test("falls back to the configs/ subdirectory", () => {
    const dir = tempRoot();
    mkdirSync(path.join(dir, "configs",),);
    const configPath = path.join(dir, "configs", "app.toml",);
    writeFileSync(configPath, "[server]\n",);

    expect(findConfigFile(dir, ["loop-lore.yaml", "app.toml",],),).toEqual({ path: configPath, ext: "toml", },);
  });

  test("returns null when nothing exists", () => {
    expect(findConfigFile(tempRoot(), ["loop-lore.yaml",],),).toBeNull();
  });
});

describe("explicitConfigFile", () => {
  test("returns null when LOOP_LORE_CONFIG is unset", () => {
    const restore = withLoopLoreConfig(undefined,);
    try {
      expect(explicitConfigFile(tempRoot(),),).toBeNull();
    } finally {
      restore();
    }
  });

  test("resolves an absolute explicit config path with its extension", () => {
    const dir = tempRoot();
    const configPath = path.join(dir, "instance-b.toml",);
    writeFileSync(configPath, "[server]\n",);
    const restore = withLoopLoreConfig(configPath,);
    try {
      expect(explicitConfigFile(dir,),).toEqual({ path: configPath, ext: "toml", },);
    } finally {
      restore();
    }
  });

  test("resolves a relative explicit config path against cwd", () => {
    const dir = tempRoot();
    const configPath = path.join(dir, "config.yaml",);
    writeFileSync(configPath, "server: {}\n",);
    const restore = withLoopLoreConfig("config.yaml",);
    try {
      expect(explicitConfigFile(dir,)?.path,).toBe(configPath,);
    } finally {
      restore();
    }
  });

  test("throws fail-loud when the explicit config file is missing", () => {
    const dir = tempRoot();
    const restore = withLoopLoreConfig(path.join(dir, "missing.yaml",),);
    try {
      expect(() => explicitConfigFile(dir,)).toThrow(/LOOP_LORE_CONFIG points to a missing file/,);
    } finally {
      restore();
    }
  });
});

describe("domainConfigsDir", () => {
  test("defaults to <cwd>/configs without an explicit config", () => {
    const dir = tempRoot();
    expect(domainConfigsDir(dir, null,),).toBe(path.join(dir, "configs",),);
    expect(domainConfigsDir(dir,),).toBe(path.join(dir, "configs",),);
  });

  test("derives <configDir>/configs from the explicit config directory", () => {
    const dir = tempRoot();
    const explicit = path.join(dir, "inst-b", "config.yaml",);
    expect(domainConfigsDir(dir, explicit,),).toBe(path.join(dir, "inst-b", "configs",),);
  });

  test("uses the configs directory itself when the explicit file lives in one", () => {
    const dir = tempRoot();
    const explicit = path.join(dir, "configs", "instance-b.yaml",);
    expect(domainConfigsDir(dir, explicit,),).toBe(path.join(dir, "configs",),);
  });
});
