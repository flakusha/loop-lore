// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { acquireInstanceLock, } from "./instance-lock";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "loop-lore-lock-",),);
  dirs.push(dir,);
  return dir;
}

/** A pid no live process owns (probed, not assumed). */
function deadPid(): number {
  for (let pid = 4_194_304; pid < 4_294_967_000; pid++) {
    try {
      process.kill(pid, 0,);
    } catch {
      return pid;
    }
  }

  throw new Error("no dead pid found for the stale-lock fixture",);
}

afterEach(() => {
  for (const dir of dirs.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

describe("acquireInstanceLock", () => {
  test("acquires, stamps this pid, and releases (file removed, idempotent)", () => {
    const dir = tempDir();
    const lock = acquireInstanceLock(dir,);
    expect(readFileSync(lock.path, "utf8",).startsWith(`${process.pid}\n`,),).toBe(true,);
    lock.release();
    expect(existsSync(lock.path,),).toBe(false,);
    lock.release();
  });

  test("a live holder (this process) blocks a second acquire", () => {
    const dir = tempDir();
    const lock = acquireInstanceLock(dir,);
    expect(() => acquireInstanceLock(dir,)).toThrow(new RegExp(`pid ${process.pid}`,),);
    lock.release();
  });

  test("a stale lock from a dead pid is reclaimed", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "instance.lock",), `${deadPid()}\n2026-01-01T00:00:00.000Z\n`,);
    const lock = acquireInstanceLock(dir,);
    expect(readFileSync(lock.path, "utf8",).startsWith(`${process.pid}\n`,),).toBe(true,);
    lock.release();
  });

  test("release never unlinks a lock file that no longer names this pid", () => {
    const dir = tempDir();
    const lock = acquireInstanceLock(dir,);
    writeFileSync(lock.path, `${deadPid()}\n`,);
    lock.release();
    expect(existsSync(lock.path,),).toBe(true,);
  });
});
