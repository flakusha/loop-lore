// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, } from "node:path";
import { fileURLToPath, } from "node:url";
import { installLoloLink, resolveLoloBinDir, windowsManualCommand, } from "./setup-lolo";

const TARGET = fileURLToPath(new URL("../bin/lolo.ts", import.meta.url,),);
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url,),);
const SCRATCH = join(REPO_ROOT, ".tmp",);
let home: string;

beforeEach(() => {
  mkdirSync(SCRATCH, { recursive: true, },);
  home = mkdtempSync(join(SCRATCH, "setup-lolo-",),);
},);

afterEach(() => {
  rmSync(home, { recursive: true, force: true, },);
},);

describe("installLoloLink", () => {
  test("is idempotent and never duplicates the link", () => {
    const first = installLoloLink({ homeDir: home, target: TARGET, },);
    const linkPath = join(home, ".local", "bin", "lolo",);

    expect(first.action,).toBe("created",);
    expect(lstatSync(linkPath,).isSymbolicLink(),).toBe(true,);
    expect(readlinkSync(linkPath,),).toBe(TARGET,);

    const second = installLoloLink({ homeDir: home, target: TARGET, },);
    expect(second.action,).toBe("unchanged",);
    expect(readdirSync(join(home, ".local", "bin",),),).toEqual(["lolo",],);
  });

  test("reports the exact Windows command instead of silently no-oping", () => {
    const result = installLoloLink({
      env: { USERPROFILE: home, },
      homeDir: home,
      platform: "win32",
      target: TARGET,
    },);

    expect(result.action,).toBe("manual",);
    expect(result.linkPath,).toBe(join(home, ".local", "bin", "lolo",),);
    expect(result.message,).toContain(windowsManualCommand(result.linkPath, TARGET,),);
    expect(existsSync(join(home, ".local", "bin",),),).toBe(false,);
    expect(resolveLoloBinDir("win32", { USERPROFILE: home, }, home,),).toBe(
      join(home, ".local", "bin",),
    );
  });

  test("prints a manual command when the link path is occupied", () => {
    const linkPath = join(home, ".local", "bin", "lolo",);
    mkdirSync(join(home, ".local", "bin",), { recursive: true, },);
    writeFileSync(linkPath, "user-owned",);

    const result = installLoloLink({ homeDir: home, target: TARGET, },);
    expect(result.action,).toBe("manual",);
    expect(readFileSync(linkPath, "utf8",),).toBe("user-owned",);
  });

  test("lolo --help works through the installed link", () => {
    installLoloLink({ homeDir: home, target: TARGET, },);
    const proc = Bun.spawnSync(["bun", join(home, ".local", "bin", "lolo",), "--help",], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        LOOP_LORE_STATE_DIR: join(home, "state",),
        LOOP_LORE_INSTANCE: "lolo-link-test",
      },
    },);

    expect(proc.exitCode,).toBe(0,);
    expect(proc.stdout.toString(),).toContain("chat create",);
  });
});
