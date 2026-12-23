// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CLI dispatch + file behavior for `lolo state backup|restore`. Every case
 * runs the real bin against a throwaway state root; no network or server.
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { basename, join, } from "node:path";
import { safeJsonParse, } from "../src/utils";

const BIN = new URL("./lolo.ts", import.meta.url,).pathname;

describe("bin/lolo.ts state dispatch", () => {
  let root: string;

  beforeEach(() => {
    const scratch = join(process.cwd(), ".tmp",);
    mkdirSync(scratch, { recursive: true, },);
    root = mkdtempSync(join(scratch, "lolo-state-",),);
    mkdirSync(join(root, "source", "uploads",), { recursive: true, },);
    writeFileSync(join(root, "source", "loop-lore.db",), "db-v1",);
    writeFileSync(join(root, "source", "uploads", "a.txt",), "asset",);
  },);

  afterEach(() => {
    rmSync(root, { recursive: true, force: true, },);
  },);

  function run(args: string[], env: Record<string, string> = {},) {
    const proc = Bun.spawnSync(["bun", BIN, ...args,], {
      cwd: root,
      env: {
        ...process.env,
        LOOP_LORE_NO_AUTOSTART: "1",
        LOOP_LORE_STATE_DIR: root,
        LOOP_LORE_INSTANCE: "source",
        ...env,
      },
    },);

    return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString(), };
  }

  function createBackup(): string {
    const result = run(["state", "backup", "--json",],);
    expect(result.exitCode,).toBe(0,);
    const parsed = safeJsonParse<{ data?: { backup?: string } }>(result.stdout,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { throw new Error("backup JSON missing",); }
    const backup = parsed.value.data?.backup;
    if (backup === undefined) { throw new Error("backup path missing",); }
    return backup;
  }

  test("help exits 0 for state, state restore, and state backup", { timeout: 30_000, }, () => {
    const top = run(["--help",],);
    expect(top.exitCode,).toBe(0,);
    expect(top.stdout,).toContain("state backup",);

    const state = run(["state", "--help",],);
    expect(state.exitCode,).toBe(0,);
    expect(state.stdout,).toContain("Usage: lolo state",);
    expect(state.stdout,).toContain("state restore <backup>",);

    const restore = run(["state", "restore", "--help",],);
    expect(restore.exitCode,).toBe(0,);
    expect(restore.stdout,).toContain("Usage: lolo state restore",);

    const backup = run(["state", "backup", "--help",],);
    expect(backup.exitCode,).toBe(0,);
    expect(backup.stdout,).toContain("Usage: lolo state backup",);
  },);

  test("state backup snapshots the current instance dir", { timeout: 30_000, }, () => {
    const backup = createBackup();
    expect(backup.startsWith(join(root, "backups", "source-",),),).toBe(true,);
    expect(existsSync(join(backup, "loop-lore.db",),),).toBe(true,);
    expect(readFileSync(join(backup, "loop-lore.db",), "utf8",),).toBe("db-v1",);
    expect(readFileSync(join(backup, "uploads", "a.txt",), "utf8",),).toBe("asset",);
  },);

  test("restore refuses a non-empty target without --force, then succeeds with --force", { timeout: 30_000, }, () => {
    const backup = createBackup();
    const occupied = join(root, "occupied",);
    mkdirSync(occupied, { recursive: true, },);
    writeFileSync(join(occupied, "keep.txt",), "keep",);

    const refused = run(["state", "restore", backup, "--instance", "occupied",],);
    expect(refused.exitCode,).toBe(1,);
    expect(refused.stderr,).toContain("is not empty",);
    expect(refused.stderr,).toContain("--force",);
    expect(readFileSync(join(occupied, "keep.txt",), "utf8",),).toBe("keep",);
    expect(existsSync(join(occupied, "loop-lore.db",),),).toBe(false,);

    const forced = run(["state", "restore", backup, "--instance", "occupied", "--force",],);
    expect(forced.exitCode,).toBe(0,);
    expect(forced.stdout,).toContain("Restored",);
    expect(readFileSync(join(occupied, "loop-lore.db",), "utf8",),).toBe("db-v1",);
    expect(readFileSync(join(occupied, "uploads", "a.txt",), "utf8",),).toBe("asset",);
    expect(readFileSync(join(occupied, "keep.txt",), "utf8",),).toBe("keep",);
  },);

  test("restore targets --instance override or the default instance dir", { timeout: 30_000, }, () => {
    const backup = createBackup();

    const override = run(["state", "restore", backup, "--instance", "fresh",],);
    expect(override.exitCode,).toBe(0,);
    expect(readFileSync(join(root, "fresh", "loop-lore.db",), "utf8",),).toBe("db-v1",);

    const defaultTarget = run(["state", "restore", backup,], { LOOP_LORE_INSTANCE: "default-target", },);
    expect(defaultTarget.exitCode,).toBe(0,);
    expect(readFileSync(join(root, "default-target", "loop-lore.db",), "utf8",),).toBe("db-v1",);
  },);

  test(
    "restore resolves a bare backup name under backups/ and errors precisely when missing",
    { timeout: 30_000, },
    () => {
      const backup = createBackup();
      const byName = run(["state", "restore", basename(backup,), "--instance", "by-name",],);
      expect(byName.exitCode,).toBe(0,);
      expect(readFileSync(join(root, "by-name", "loop-lore.db",), "utf8",),).toBe("db-v1",);

      const missingAbs = run(["state", "restore", "/nonexistent/backup-dir", "--instance", "x",],);
      expect(missingAbs.exitCode,).toBe(1,);
      expect(missingAbs.stderr,).toContain("backup not found: /nonexistent/backup-dir",);

      const missingName = run(["state", "restore", "no-such-backup", "--instance", "x",],);
      expect(missingName.exitCode,).toBe(1,);
      expect(missingName.stderr,).toContain(join(root, "backups", "no-such-backup",),);
    },
  );

  test("backup failure exits non-zero without crashing", { timeout: 30_000, }, () => {
    const result = run(["state", "backup",], { LOOP_LORE_INSTANCE: "absent", },);
    expect(result.exitCode,).toBe(1,);
    expect(result.stderr,).toContain("error: backup failed",);
  },);
});
