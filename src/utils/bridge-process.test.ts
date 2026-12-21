// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Process-runner coverage: the secret env scrub (with its escape hatches) and
 * the abort path. Shell stubs stand in for the bridge binaries; no Blender or
 * Python is executed.
 *
 * Resource contract: each test owns a unique `mkdtemp` fixture directory under
 * `.tmp/bridge-process`, removed in `afterEach`.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { bridgeScriptDigest, buildBridgeEnv, runBridgeProcess, type RunBridgeProcessOptions, } from "./bridge-process";

const TMP_ROOT = ".tmp/bridge-process";
mkdirSync(TMP_ROOT, { recursive: true, },);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(TMP_ROOT, "fixture-",),);
},);

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, },);
},);

function writeStub(name: string, body: string,): string {
  const path = join(dir, name,);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { encoding: "utf8", mode: 0o755, },);
  return path;
}

function runOptions(extra: Partial<RunBridgeProcessOptions> = {},): RunBridgeProcessOptions {
  return {
    timeoutMs: 2_000,
    scriptDigest: "0".repeat(64,),
    maxStreamChars: 10_000,
    fallbackBinary: "stub",
    ...extra,
  };
}

test("buildBridgeEnv drops secret-looking names and keeps platform vars", () => {
  const child = buildBridgeEnv({
    PATH: "/bin",
    HOME: "/home/x",
    LANG: "en_US.UTF-8",
    DISPLAY: ":0",
    CUDA_VISIBLE_DEVICES: "0",
    BLENDER_USER_CONFIG: "/b",
    OPENAI_API_KEY: "sk-x",
    HF_TOKEN: "t",
    AWS_SECRET_ACCESS_KEY: "s",
    DB_PASSWORD: "p",
    SERVICE_CREDENTIALS: "c",
    EMPTY_VALUE: undefined,
  },);

  expect(child,).toEqual({
    PATH: "/bin",
    HOME: "/home/x",
    LANG: "en_US.UTF-8",
    DISPLAY: ":0",
    CUDA_VISIBLE_DEVICES: "0",
    BLENDER_USER_CONFIG: "/b",
  },);
});

test("buildBridgeEnv honours allowEnv and merges explicit env last", () => {
  const child = buildBridgeEnv(
    { PATH: "/bin", NEEDED_TOKEN: "keep", OTHER_TOKEN: "drop", },
    { allowEnv: ["NEEDED_TOKEN",], env: { CALLER_SECRET: "explicit", OTHER_TOKEN: undefined, }, },
  );

  expect(child,).toEqual({ PATH: "/bin", NEEDED_TOKEN: "keep", CALLER_SECRET: "explicit", },);
});

test("the child inherits platform vars through the scrub", async () => {
  const outPath = join(dir, "env",);
  const stub = writeStub("env.sh", `printf '%s\\n' "$PATH" "$HOME" > ${outPath}`,);
  const result = await runBridgeProcess([stub,], runOptions(),);

  expect(result.exitCode,).toBe(0,);
  const [path, home,] = readFileSync(outPath, "utf8",).trim().split("\n",);
  expect(path,).toBe(process.env.PATH,);
  expect(home,).toBe(process.env.HOME,);
});

test("abort kills the process group and resolves cancelled", async () => {
  const pidPath = join(dir, "child.pid",);
  const stub = writeStub(
    "stubborn.sh",
    `trap '' TERM
echo $$ > ${pidPath}
while :; do sleep 1; done`,
  );

  const controller = new AbortController();
  const started = Date.now();
  const pending = runBridgeProcess([stub,], runOptions({ timeoutMs: 30_000, signal: controller.signal, },),);
  setTimeout(() => controller.abort(), 100,);

  const result = await pending;
  expect(result.cancelled,).toBe(true,);
  expect(result.timedOut,).toBe(false,);
  expect(result.exitCode,).toBeNull();
  expect(Date.now() - started,).toBeLessThan(10_000,);

  const pid = Number(readFileSync(pidPath, "utf8",).trim(),);
  await Bun.sleep(50,);
  expect(() => process.kill(pid, 0,)).toThrow();
}, { timeout: 15_000, },);

test("an already-aborted signal returns cancelled without spawning", async () => {
  const marker = join(dir, "spawned",);
  const stub = writeStub("marker.sh", `touch ${marker}`,);
  const controller = new AbortController();
  controller.abort();

  const result = await runBridgeProcess([stub,], runOptions({ signal: controller.signal, },),);

  expect(result.cancelled,).toBe(true,);
  expect(existsSync(marker,),).toBe(false,);
});

const sha256 = (value: string | Uint8Array,): string => createHash("sha256",).update(value,).digest("hex",);

describe("bridgeScriptDigest", () => {
  test("hashes a string as sha256 hex", () => {
    expect(bridgeScriptDigest("abc",),).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    expect(bridgeScriptDigest("",),).toBe(sha256("",),);
  });

  test("hashes the exact bytes of Buffer and Uint8Array inputs", () => {
    const bytes = new Uint8Array([0xe4, 0xb8, 0x96, 0xe7, 0x95, 0x8c,],);
    expect(bridgeScriptDigest(bytes,),).toBe(sha256(bytes,),);
    expect(bridgeScriptDigest(Buffer.from(bytes,),),).toBe(sha256(bytes,),);
  });

  test("produces the same digest for equal byte content across input types", () => {
    const text = "probe-expression";
    expect(bridgeScriptDigest(text,),).toBe(bridgeScriptDigest(Buffer.from(text,),),);
    expect(bridgeScriptDigest(text,),).not.toBe(bridgeScriptDigest(`${text}\n`,),);
  });
});
