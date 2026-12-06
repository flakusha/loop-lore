// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** TUI log bootstrap: the file exists before the logger does, or nothing throws. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { resetEffectiveServerBindForTests, STATE_DIR_ENV_VAR, } from "../config/state-dir";
import { ensureTuiLogFile, tuiLogPath, } from "./log-path";

let dir = "";
let saved: string | undefined;

beforeEach(() => {
  saved = process.env[STATE_DIR_ENV_VAR];
  dir = mkdtempSync(join(tmpdir(), "loop-lore-tui-log-",),);
  process.env[STATE_DIR_ENV_VAR] = dir;
  resetEffectiveServerBindForTests();
},);

afterEach(() => {
  if (saved === undefined) {
    delete process.env[STATE_DIR_ENV_VAR];
  } else {
    process.env[STATE_DIR_ENV_VAR] = saved;
  }

  resetEffectiveServerBindForTests();
  rmSync(dir, { recursive: true, force: true, },);
},);

describe("ensureTuiLogFile", () => {
  test("creates the per-instance JSONL file under the state dir", () => {
    ensureTuiLogFile();

    const logPath = tuiLogPath();
    expect(logPath.startsWith(dir,),).toBe(true,);
    expect(logPath.endsWith(join("logs", "tui.jsonl",),),).toBe(true,);
    expect(existsSync(logPath,),).toBe(true,);
  });

  test("a second call preserves an already-started log", () => {
    ensureTuiLogFile();
    const logPath = tuiLogPath();
    ensureTuiLogFile();

    expect(readFileSync(logPath, "utf-8",),).toBe("",);
    expect(existsSync(logPath,),).toBe(true,);
  });

  test("an unusable state dir never throws", () => {
    const blocker = join(dir, "blocker",);
    writeFileSync(blocker, "x",);
    process.env[STATE_DIR_ENV_VAR] = blocker;

    expect(() => ensureTuiLogFile()).not.toThrow();
  });
});
