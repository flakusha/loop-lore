// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { basename, join, sep, } from "node:path";

import { backupInstanceState, resolveStateTarget, restoreStateBackup, } from "./state";

const originalStateDir = process.env.LOOP_LORE_STATE_DIR;
const originalInstance = process.env.LOOP_LORE_INSTANCE;

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ll-state-",),);
  process.env.LOOP_LORE_STATE_DIR = root;
  process.env.LOOP_LORE_INSTANCE = `state-${Math.random().toString(36,).slice(2,)}`;
},);

afterEach(() => {
  rmSync(root, { recursive: true, force: true, },);
},);

afterAll(() => {
  const restore = (name: string, value: string | undefined,) => {
    if (value === undefined) { delete process.env[name]; }
    else { process.env[name] = value; }
  };

  restore("LOOP_LORE_STATE_DIR", originalStateDir,);
  restore("LOOP_LORE_INSTANCE", originalInstance,);
},);

function writeInstance(slug: string, content: string,): string {
  const dir = join(root, slug,);
  mkdirSync(join(dir, "uploads",), { recursive: true, },);
  writeFileSync(join(dir, "loop-lore.db",), content,);
  writeFileSync(join(dir, "uploads", "a.txt",), "asset",);
  return dir;
}

describe("resolveStateTarget", () => {
  test("explicit instance slug resolves under the env state root", () => {
    const target = resolveStateTarget("alpha",);
    expect(target.stateRoot,).toBe(root,);
    expect(target.slug,).toBe("alpha",);
    expect(target.instanceDir,).toBe(join(root, "alpha",),);
  });

  test("omitted instance reads LOOP_LORE_INSTANCE from the environment", () => {
    process.env.LOOP_LORE_INSTANCE = "beta-inst";
    const target = resolveStateTarget();
    expect(target.slug,).toBe("beta-inst",);
    expect(target.instanceDir,).toBe(join(root, "beta-inst",),);
  });

  test("a dot-only instance collapses to a safe single-segment slug", () => {
    const target = resolveStateTarget("..",);
    expect(target.slug.length,).toBeGreaterThan(0,);
    expect(target.slug,).not.toContain(sep,);
    expect(target.slug,).not.toBe("..",);
    expect(target.instanceDir,).toBe(join(root, target.slug,),);
  });
});

describe("backupInstanceState", () => {
  test("snapshots the instance dir into <stateRoot>/backups", () => {
    writeInstance("alpha", "db-v1",);
    const result = backupInstanceState("alpha",);
    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error(result.error,); }
    expect(result.data.target,).toBe(join(root, "alpha",),);
    expect(result.data.backup.startsWith(join(root, "backups",) + sep,),).toBe(true,);
    expect(readFileSync(join(result.data.backup, "loop-lore.db",), "utf8",),).toBe("db-v1",);
    expect(existsSync(join(result.data.backup, "uploads", "a.txt",),),).toBe(true,);
  });

  test("missing instance dir reports a failed backup", () => {
    const result = backupInstanceState("no-such-instance",);

    expect(result.ok,).toBe(false,);

    if (result.ok) { throw new Error("expected refusal",); }

    expect(result.error,).toContain("backup failed",);
  });

  test("ephemeral PORT=0 without an instance reports the resolve failure", () => {
    const prevInstance = process.env.LOOP_LORE_INSTANCE;
    const prevPort = process.env.PORT;

    delete process.env.LOOP_LORE_INSTANCE;
    process.env.PORT = "0";

    try {
      const result = backupInstanceState();

      expect(result.ok,).toBe(false,);

      if (result.ok) { throw new Error("expected refusal",); }

      expect(result.error,).toContain("ephemeral",);
    } finally {
      if (prevInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else { process.env.LOOP_LORE_INSTANCE = prevInstance; }

      if (prevPort === undefined) { delete process.env.PORT; }
      else { process.env.PORT = prevPort; }
    }
  });
});

describe("restoreStateBackup", () => {
  test("round-trips a snapshot into another instance by bare name and absolute path", () => {
    writeInstance("source", "db-v1",);
    const backup = backupInstanceState("source",);
    if (!backup.ok) { throw new Error(backup.error,); }

    const byName = restoreStateBackup(basename(backup.data.backup,), { instance: "dest", },);
    expect(byName.ok,).toBe(true,);
    expect(readFileSync(join(root, "dest", "loop-lore.db",), "utf8",),).toBe("db-v1",);

    const byPath = restoreStateBackup(backup.data.backup, { instance: "dest2", },);
    expect(byPath.ok,).toBe(true,);
    expect(readFileSync(join(root, "dest2", "uploads", "a.txt",), "utf8",),).toBe("asset",);
  });

  test("refuses a .tmp partial snapshot name", () => {
    const partial = join(root, "backups", "alpha-partial.tmp",);
    mkdirSync(partial, { recursive: true, },);
    writeFileSync(join(partial, "loop-lore.db",), "torn",);
    const result = restoreStateBackup("alpha-partial.tmp", { instance: "dest", },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected refusal",); }
    expect(result.error,).toContain("temporary",);
    expect(existsSync(join(root, "dest", "loop-lore.db",),),).toBe(false,);
  });

  test("refuses a relative backup name that escapes the backups dir", () => {
    writeInstance("outside", "db-x",);
    const result = restoreStateBackup(join("..", "outside",), { instance: "dest", },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected refusal",); }
    expect(result.error,).toContain("escapes",);
  });

  test("refuses a non-empty target without force", () => {
    writeInstance("source", "db-v1",);

    const backup = backupInstanceState("source",);

    if (!backup.ok) { throw new Error(backup.error,); }

    writeInstance("dest", "db-live",);

    const result = restoreStateBackup(basename(backup.data.backup,), { instance: "dest", },);

    expect(result.ok,).toBe(false,);

    if (result.ok) { throw new Error("expected refusal",); }

    expect(result.error,).toContain("not empty",);
    expect(readFileSync(join(root, "dest", "loop-lore.db",), "utf8",),).toBe("db-live",);
  });

  test("reports restore failure when the target path is a file", () => {
    writeInstance("source", "db-v1",);

    const backup = backupInstanceState("source",);

    if (!backup.ok) { throw new Error(backup.error,); }

    writeFileSync(join(root, "filedest",), "not-a-dir",);

    const result = restoreStateBackup(backup.data.backup, { instance: "filedest", },);

    expect(result.ok,).toBe(false,);

    if (result.ok) { throw new Error("expected refusal",); }

    expect(result.error,).toContain("restore failed",);
  });

  test("ephemeral PORT=0 without an instance reports the resolve failure", () => {
    const prevInstance = process.env.LOOP_LORE_INSTANCE;
    const prevPort = process.env.PORT;

    delete process.env.LOOP_LORE_INSTANCE;
    process.env.PORT = "0";

    try {
      const result = restoreStateBackup("anything", {},);

      expect(result.ok,).toBe(false,);

      if (result.ok) { throw new Error("expected refusal",); }

      expect(result.error,).toContain("ephemeral",);
    } finally {
      if (prevInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else { process.env.LOOP_LORE_INSTANCE = prevInstance; }

      if (prevPort === undefined) { delete process.env.PORT; }
      else { process.env.PORT = prevPort; }
    }
  });

  test("missing bare backup name reports not found", () => {
    const result = restoreStateBackup("no-such-backup", { instance: "dest", },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected refusal",); }
    expect(result.error,).toContain("backup not found",);
  });
});
