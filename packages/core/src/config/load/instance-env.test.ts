// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/instance-env.test.ts — parsing and unset-only loading of
// the per-instance env file (<instanceDir>/env).

import { afterEach, beforeEach, expect, test, } from "bun:test";
import fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { loadInstanceEnvFile, parseInstanceEnvContent, } from "./instance-env";

test("parse: comments, blanks, export prefix, quotes, invalid lines", () => {
  const entries = parseInstanceEnvContent([
    "# a comment",
    "",
    "HONKBOX_API_KEY=abc123",
    "export HONKBOX_BASE_URL=http://127.0.0.1:9010/v1",
    'QUOTED="two words"',
    "SINGLE='sq'",
    "NO_EQUALS_LINE",
    "9BAD=nope",
    "  SPACED = padded  ",
  ].join("\n",),);
  expect(entries,).toEqual([
    { key: "HONKBOX_API_KEY", value: "abc123", },
    { key: "HONKBOX_BASE_URL", value: "http://127.0.0.1:9010/v1", },
    { key: "QUOTED", value: "two words", },
    { key: "SINGLE", value: "sq", },
    { key: "SPACED", value: "padded", },
  ],);
});

let stateRoot = "";
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  stateRoot = mkdtempSync(path.join(tmpdir(), "loop-lore-instance-env-",),);
  for (const key of ["LOOP_LORE_STATE_DIR", "LOOP_LORE_INSTANCE", "HONKBOX_API_KEY",]) {
    saved[key] = process.env[key];
  }
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(saved,)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  rmSync(stateRoot, { recursive: true, force: true, },);
},);

function writeEnvFile(content: string,): void {
  const dir = path.join(stateRoot, "default",);
  mkdirSync(dir, { recursive: true, },);
  writeFileSync(path.join(dir, "env",), content, "utf8",);
}

test("load: sets only unset keys, real env wins", () => {
  process.env["LOOP_LORE_STATE_DIR"] = stateRoot;
  delete process.env["LOOP_LORE_INSTANCE"];
  delete process.env["HONKBOX_API_KEY"];
  writeEnvFile("HONKBOX_API_KEY=from-file\nOTHER=1\n",);
  const env: Record<string, string | undefined> = { LOOP_LORE_STATE_DIR: stateRoot, OTHER: "already-set", };
  const loaded = loadInstanceEnvFile(env, { host: "localhost", port: 3000, },);
  // Explicit server bind selects port-3000 dir; the file there is absent.
  expect(loaded,).toEqual([],);
  const loadedDefault = loadInstanceEnvFile(env,);
  expect(loadedDefault,).toEqual(["HONKBOX_API_KEY",],);
  expect(env["HONKBOX_API_KEY"],).toBe("from-file",);
  expect(env["OTHER"],).toBe("already-set",);
});

test("load: missing file is a no-op", () => {
  process.env["LOOP_LORE_STATE_DIR"] = stateRoot;
  delete process.env["LOOP_LORE_INSTANCE"];
  expect(loadInstanceEnvFile({} as Record<string, string | undefined>,),).toEqual([],);
  expect(fs.existsSync(path.join(stateRoot, "default", "env",),),).toBe(false,);
});
