// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import fs, { mkdtempSync, readFileSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { createLogger, } from "../../logger";
import { resetEffectiveServerBindForTests, } from "../state-dir";
import { loadConfig, } from "./load";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

const SECRET_KEYS = [
  "AUTH_JWT_SECRET",
  "AUTH_CSRF_SECRET",
  "AUTH_ADMIN_USERNAME",
  "AUTH_ADMIN_PASSWORD",
  "AUTH_REQUIRED",
  "LOOP_LORE_RUN_MODE",
  "LOOP_LORE_STATE_DIR",
  "LOOP_LORE_INSTANCE",
  "NODE_ENV",
  "HOST",
  "PORT",
] as const;

let saved: Map<string, string | undefined>;
let cwdDir = "";
let stateDir = "";

beforeEach(() => {
  saved = new Map(SECRET_KEYS.map((key,) => [key, process.env[key],]),);
  cwdDir = mkdtempSync(path.join(tmpdir(), "ll-load-bootstrap-cwd-",),);
  stateDir = mkdtempSync(path.join(tmpdir(), "ll-load-bootstrap-state-",),);
  for (const key of SECRET_KEYS) { delete process.env[key]; }
  process.env.NODE_ENV = "production";
  process.env.LOOP_LORE_STATE_DIR = stateDir;
  process.env.LOOP_LORE_INSTANCE = "testinst";
  resetEffectiveServerBindForTests();
},);

afterEach(() => {
  resetEffectiveServerBindForTests();
  for (const [key, value,] of saved) {
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }

  rmSync(cwdDir, { recursive: true, force: true, },);
  rmSync(stateDir, { recursive: true, force: true, },);
},);

describe("loadConfig first-boot auth bootstrap", () => {
  test("no config, non-dev, unset AUTH_REQUIRED: creates auth-required config and seeds instance env", () => {
    const config = loadConfig(cwdDir,);

    expect(config.auth.required,).toBe(true,);

    const localPath = path.join(cwdDir, "config.local.yaml",);
    expect(fs.existsSync(localPath,),).toBe(true,);
    const localText = readFileSync(localPath, "utf8",);
    expect(localText,).toContain("auth:",);
    expect(localText,).toContain("required: true",);
    expect(localText,).not.toContain("AUTH_JWT_SECRET",);
    expect(localText,).not.toContain("adminPassword",);
    expect(localText.toLowerCase(),).not.toContain("secret:",);

    const envPath = path.join(stateDir, "testinst", "env",);
    expect(fs.existsSync(envPath,),).toBe(true,);
    const envText = readFileSync(envPath, "utf8",);
    expect(envText,).toContain("AUTH_JWT_SECRET=",);
    expect(envText,).toContain("AUTH_CSRF_SECRET=",);
    expect(envText,).toContain("AUTH_ADMIN_USERNAME=",);
    expect(envText,).toContain("AUTH_ADMIN_PASSWORD=",);
  });

  test("skipFirstBootPromotion probe does not create files", () => {
    expect(() => loadConfig(cwdDir, { skipFirstBootPromotion: true, },)).toThrow(/solo\/demo mode/,);

    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
    expect(fs.existsSync(path.join(stateDir, "testinst", "env",),),).toBe(false,);
  });

  test("existing config file is not overwritten (operator-owned)", () => {
    const localPath = path.join(cwdDir, "config.local.yaml",);
    fs.writeFileSync(localPath, "auth:\n  required: false\n", "utf8",);

    expect(() => loadConfig(cwdDir,)).toThrow(/solo\/demo mode/,);

    expect(readFileSync(localPath, "utf8",),).toBe("auth:\n  required: false\n",);
  });

  test("explicit AUTH_REQUIRED intent is not overridden", () => {
    process.env.AUTH_REQUIRED = "false";

    expect(() => loadConfig(cwdDir,)).toThrow(/solo\/demo mode/,);

    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
  });

  test("dev run mode keeps solo behavior without bootstrap", () => {
    process.env.LOOP_LORE_RUN_MODE = "dev";

    const config = loadConfig(cwdDir,);

    expect(config.auth.required,).toBe(false,);
    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
  });

  test("test/skipInstanceEnv path does not pollute", () => {
    process.env.NODE_ENV = "test";

    expect(() => loadConfig(cwdDir,)).toThrow(/solo\/demo mode/,);

    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
    expect(fs.existsSync(path.join(stateDir, "testinst", "env",),),).toBe(false,);
  });

  test("instance env AUTH_REQUIRED=false on non-dev blocks first-boot auth bootstrap", () => {
    const instanceDir = path.join(stateDir, "testinst",);
    fs.mkdirSync(instanceDir, { recursive: true, },);
    fs.writeFileSync(path.join(instanceDir, "env",), "AUTH_REQUIRED=false\n", "utf8",);

    expect(() => loadConfig(cwdDir,)).toThrow(/solo\/demo mode/,);

    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
  });

  test("instance env AUTH_REQUIRED=true on non-dev boots auth-required without config write", () => {
    const instanceDir = path.join(stateDir, "testinst",);
    fs.mkdirSync(instanceDir, { recursive: true, },);
    fs.writeFileSync(path.join(instanceDir, "env",), "AUTH_REQUIRED=true\n", "utf8",);

    const config = loadConfig(cwdDir,);

    expect(config.auth.required,).toBe(true,);
    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
    const envText = readFileSync(path.join(instanceDir, "env",), "utf8",);
    expect(envText,).toContain("AUTH_JWT_SECRET=",);
    expect(envText,).toContain("AUTH_REQUIRED=true",);
  });

  test("instance env AUTH_REQUIRED=true on dev refuses solo boot", () => {
    process.env.LOOP_LORE_RUN_MODE = "dev";
    const instanceDir = path.join(stateDir, "testinst",);
    fs.mkdirSync(instanceDir, { recursive: true, },);
    fs.writeFileSync(path.join(instanceDir, "env",), "AUTH_REQUIRED=true\n", "utf8",);

    expect(() => loadConfig(cwdDir,)).toThrow(/solo\/demo mode/,);
  });

  test("unwritable project dir warns and boots with in-memory auth required", () => {
    if (typeof process.getuid === "function" && process.getuid() === 0) { return; }
    fs.chmodSync(cwdDir, 0o500,);
    const originalWrite = process.stderr.write;
    const warnings: string[] = [];
    process.stderr.write = ((chunk: unknown,) => {
      warnings.push(String(chunk,),);
      return true;
    }) as typeof process.stderr.write;

    let authRequired: boolean | undefined;
    try {
      authRequired = loadConfig(cwdDir,).auth.required;
    } finally {
      process.stderr.write = originalWrite;
      fs.chmodSync(cwdDir, 0o700,);
    }

    expect(authRequired,).toBe(true,);
    expect(warnings.some((w,) => w.includes("could not write first-boot auth config",)),).toBe(true,);
    expect(fs.existsSync(path.join(cwdDir, "config.local.yaml",),),).toBe(false,);
  });
});
