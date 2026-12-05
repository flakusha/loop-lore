// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { createLogger, } from "../logger";
import { clearSessionToken, readSessionToken, sessionTokenPath, writeSessionToken, } from "./session-token";

createLogger({ level: "error", },);

const originalStateDir = process.env.LOOP_LORE_STATE_DIR;
const originalInstance = process.env.LOOP_LORE_INSTANCE;
const scratch = join(process.cwd(), ".tmp",);
let dir: string;

beforeEach(() => {
  mkdirSync(scratch, { recursive: true, },);
  dir = mkdtempSync(join(scratch, "ll-session-token-",),);
  process.env.LOOP_LORE_STATE_DIR = dir;
  process.env.LOOP_LORE_INSTANCE = `instance-${Math.random().toString(36,).slice(2,)}`;
},);

afterAll(() => {
  if (originalStateDir === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
  else { process.env.LOOP_LORE_STATE_DIR = originalStateDir; }

  if (originalInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
  else { process.env.LOOP_LORE_INSTANCE = originalInstance; }
},);

describe("session token state file", () => {
  it("round-trips a token from an owner-only file", () => {
    expect(readSessionToken(),).toBeUndefined();
    writeSessionToken("jwt-abc",);
    expect(readSessionToken(),).toBe("jwt-abc",);
    expect(statSync(sessionTokenPath(),).mode & 0o777,).toBe(0o600,);
  });

  it("clears only the stored token", () => {
    writeSessionToken("jwt-abc",);
    clearSessionToken();
    expect(readSessionToken(),).toBeUndefined();
    clearSessionToken();
  });

  it("prefers a stored token over an explicit config token", () => {
    writeFileSync(join(dir, "config.toml",), "[tui]\nsessionToken = 'from-config'\n",);
    writeSessionToken("from-state",);
    const cwd = process.cwd();
    process.chdir(dir,);
    try {
      expect(readSessionToken(),).toBe("from-state",);
    } finally {
      process.chdir(cwd,);
    }
  });

  it("falls back to the config token when no state token is stored", () => {
    writeFileSync(join(dir, "config.toml",), "[tui]\nsessionToken = 'from-config'\n",);
    const cwd = process.cwd();
    process.chdir(dir,);
    try {
      expect(readSessionToken(),).toBe("from-config",);
    } finally {
      process.chdir(cwd,);
    }
  });

  it("token lookup never promotes first-boot secrets", () => {
    const isolated = mkdtempSync(join(tmpdir(), "ll-token-lookup-",),);
    const cwd = process.cwd();
    const nodeEnv = process.env.NODE_ENV;
    const names = [
      "NSFW_PII_SECRET",
      "NSFW_FLAG_REPORTER_HASH_SECRET",
      "NSFW_MODERATION_HMAC_SECRET",
      "TELEMETRY_PII_SECRET",
    ];

    const saved = names.map((name,) => process.env[name]);
    for (const name of names) { delete process.env[name]; }
    delete process.env.NODE_ENV;
    process.chdir(isolated,);
    try {
      expect(readSessionToken(),).toBeUndefined();
      expect(existsSync(join(isolated, "config.local.yaml",),),).toBe(false,);
    } finally {
      process.chdir(cwd,);
      if (nodeEnv === undefined) { delete process.env.NODE_ENV; }
      else { process.env.NODE_ENV = nodeEnv; }

      for (const [index, name,] of names.entries()) {
        const value = saved[index];
        if (value === undefined) { delete process.env[name]; }
        else { process.env[name] = value; }
      }
    }
  });

  it("rejects a blank token", () => {
    expect(() => writeSessionToken("  ",)).toThrow(/must not be empty/,);
  });
});
