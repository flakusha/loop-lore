// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/instance-env-seed.test.ts — first-boot seeding of the
// per-instance env file (<instanceDir>/env).

import { afterEach, beforeEach, expect, test, } from "bun:test";
import fs from "node:fs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { resetEffectiveServerBindForTests, } from "../state-dir";
import { parseInstanceEnvContent, } from "./instance-env";
import { seedInstanceEnvFile, } from "./instance-env-seed";

const INSTANCE = "inst";
let stateRoot = "";

beforeEach(() => {
  stateRoot = mkdtempSync(path.join(tmpdir(), "loop-lore-instance-env-seed-",),);
  resetEffectiveServerBindForTests();
},);

afterEach(() => {
  resetEffectiveServerBindForTests();
  rmSync(stateRoot, { recursive: true, force: true, },);
},);

function baseEnv(): Record<string, string | undefined> {
  return { LOOP_LORE_STATE_DIR: stateRoot, LOOP_LORE_INSTANCE: INSTANCE, };
}

function envFilePath(): string {
  return path.join(stateRoot, INSTANCE, "env",);
}

function writeEnvFile(content: string,): void {
  mkdirSync(path.dirname(envFilePath(),), { recursive: true, },);
  writeFileSync(envFilePath(), content, "utf8",);
}

function parsedMap(content: string,): Map<string, string> {
  return new Map(parseInstanceEnvContent(content,).map(({ key, value, },) => [key, value,]),);
}

const SERVER = { host: "localhost", port: 3000, };

test("fresh instance seeds auth secrets and admin credentials mode 0600", () => {
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
  ],);
  expect(fs.existsSync(envFilePath(),),).toBe(true,);
  expect(statSync(envFilePath(),).mode & 0o777,).toBe(0o600,);

  const content = readFileSync(envFilePath(), "utf8",);
  const entries = parsedMap(content,);
  for (const key of seeded) {
    expect(entries.has(key,),).toBe(true,);
  }
  expect(entries.get("AUTH_ADMIN_USERNAME",),).toBe("admin",);
  expect((entries.get("AUTH_JWT_SECRET",) ?? "").length,).toBeGreaterThanOrEqual(32,);
  expect((entries.get("AUTH_CSRF_SECRET",) ?? "").length,).toBeGreaterThanOrEqual(32,);
  expect((entries.get("AUTH_ADMIN_PASSWORD",) ?? "").length,).toBeGreaterThan(0,);
  expect(content.includes("SERVER_ENCRYPTION_KEY",),).toBe(false,);

  for (const key of seeded) {
    expect(env[key],).toBe(entries.get(key,),);
  }
  expect(env["AUTH_REQUIRED"],).toBe("true",);
});

test("re-boot with env file present does not overwrite it", () => {
  seedInstanceEnvFile({ ...baseEnv(), AUTH_REQUIRED: "true", }, SERVER,);
  const before = readFileSync(envFilePath(), "utf8",);

  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([],);
  expect(readFileSync(envFilePath(), "utf8",),).toBe(before,);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
});

test("process env key is skipped and wins over generated value", () => {
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", AUTH_JWT_SECRET: "operator-secret", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual(["AUTH_CSRF_SECRET", "AUTH_ADMIN_USERNAME", "AUTH_ADMIN_PASSWORD",],);
  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.includes("AUTH_JWT_SECRET",),).toBe(false,);
  expect(env["AUTH_JWT_SECRET"],).toBe("operator-secret",);
});

test("partial file keeps existing line and appends only missing keys", () => {
  const original = "AUTH_JWT_SECRET=existing-secret\n";
  writeEnvFile(original,);
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual(["AUTH_CSRF_SECRET", "AUTH_ADMIN_USERNAME", "AUTH_ADMIN_PASSWORD",],);
  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.startsWith(original,),).toBe(true,);
  const appended = content.slice(original.length,);
  expect(appended.startsWith("\n# auto-seeded\n",),).toBe(true,);
  const entries = parsedMap(content,);
  expect(entries.get("AUTH_JWT_SECRET",),).toBe("existing-secret",);
  for (const key of seeded) {
    expect(entries.get(key,),).toBe(env[key],);
  }
});

test("ephemeral port 0 without pinned instance is a no-op", () => {
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  delete env["LOOP_LORE_INSTANCE"];
  const seeded = seedInstanceEnvFile(env, { host: "localhost", port: 0, },);

  expect(seeded,).toEqual([],);
  expect(fs.readdirSync(stateRoot,),).toEqual([],);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
});

test("read-only caller with skipFirstBootPromotion writes nothing", () => {
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER, undefined, { skipFirstBootPromotion: true, },);

  expect(seeded,).toEqual([],);
  expect(fs.existsSync(envFilePath(),),).toBe(false,);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
});

test("solo mode never sets AUTH_REQUIRED and seeds nothing", () => {
  const env = baseEnv();
  expect(seedInstanceEnvFile(env, SERVER, { auth: { required: false, }, },),).toEqual([],);
  expect(env["AUTH_REQUIRED"],).toBeUndefined();
  expect(fs.existsSync(envFilePath(),),).toBe(false,);

  const envDefault = baseEnv();
  expect(seedInstanceEnvFile(envDefault, SERVER,),).toEqual([],);
  expect(envDefault["AUTH_REQUIRED"],).toBeUndefined();
  expect(envDefault["AUTH_JWT_SECRET"],).toBeUndefined();
  expect(fs.existsSync(envFilePath(),),).toBe(false,);
});

test("existing unrelated key is preserved when seeding", () => {
  writeEnvFile("HONKBOX_API_KEY=keep-me\n",);
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
  ],);
  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.startsWith("HONKBOX_API_KEY=keep-me\n",),).toBe(true,);
  expect(parsedMap(content,).get("HONKBOX_API_KEY",),).toBe("keep-me",);
});

test("blank required value is replaced in place", () => {
  writeEnvFile("AUTH_JWT_SECRET=\n",);
  const env = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toContain("AUTH_JWT_SECRET",);
  const content = readFileSync(envFilePath(), "utf8",);
  const jwtLines = content.split("\n",).filter((line,) => line.startsWith("AUTH_JWT_SECRET=",));
  expect(jwtLines.length,).toBe(1,);
  const value = jwtLines[0]!.slice("AUTH_JWT_SECRET=".length,);
  expect(value.length,).toBeGreaterThanOrEqual(32,);
  expect(env["AUTH_JWT_SECRET"],).toBe(value,);
});
