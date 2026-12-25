// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fake-command coverage for the python3 bridge. No python interpreter is
 * ever executed; each test writes a shell stub that prints a fixed document.
 */
import { afterEach, beforeEach, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, } from "node:path";
import { appTmpRoot, } from "../test-utils/tmp-root";
import {
  __resetPythonLocks,
  parsePythonCapabilities,
  probePython,
  runPythonJob,
} from "./bridge";

const TMP_ROOT = ".tmp/python-bridge";
mkdirSync(TMP_ROOT, { recursive: true, },);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(TMP_ROOT, "fixture-",),);
  __resetPythonLocks();
},);

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, },);
  __resetPythonLocks();
},);

function writeStub(name: string, body: string,): string {
  const path = join(dir, name,);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { encoding: "utf8", mode: 0o755, },);
  return path;
}

function writeRecipe(name = "job.py",): string {
  const path = join(dir, name,);
  writeFileSync(path, "# operator recipe (never executed by these tests)\n",);
  return path;
}

function readLines(path: string,): string[] {
  return readFileSync(path, "utf8",).split("\n",).filter((line,) => line.length > 0);
}

test("probe reports the interpreter version from a fake python", async () => {
  const argvPath = join(dir, "argv",);
  const stub = writeStub(
    "probe.sh",
    `printf '%s\\n' "$@" > ${argvPath}\necho 'PY_CAP={"version":"3.12.1"}'`,
  );

  const result = await probePython({ binary: stub, timeoutMs: 2_000, },);
  expect(result.ok,).toBe(true,);
  if (!result.ok) { return; }
  expect(result.info.version,).toBe("3.12.1",);
  expect(result.info.supported,).toBe(true,);
  expect(result.provenance.scriptDigest,).toHaveLength(64,);
  expect(result.provenance.exitCode,).toBe(0,);
  expect(readLines(argvPath,).slice(0, 1,),).toEqual(["-c",],);
});

test("probe is malformed without a capabilities document", async () => {
  const stub = writeStub("quiet.sh", `echo 'no marker here'`,);

  const result = await probePython({ binary: stub, timeoutMs: 2_000, },);
  expect(result,).toEqual({
    ok: false,
    status: "malformed",
    message: "Python probe emitted no capabilities document",
    provenance: expect.objectContaining({ exitCode: 0, timedOut: false, },),
  },);
});

test("probe is unavailable when the binary exits nonzero", async () => {
  const stub = writeStub("missing.sh", `exit 7`,);

  const result = await probePython({ binary: stub, timeoutMs: 2_000, },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("unavailable",);
});

test("probe times out on a hanging binary", async () => {
  const stub = writeStub("slow.sh", `exec sleep 5`,);

  const result = await probePython({ binary: stub, timeoutMs: 60, },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("timeout",);
  expect(result.provenance?.timedOut,).toBe(true,);
});

test("run passes the recipe, separator, and JSON payload", async () => {
  const argvPath = join(dir, "argv",);
  const executedCopy = join(dir, "executed.py",);
  const stub = writeStub("run.sh", `printf '%s\\n' "$@" > ${argvPath}\ncp "$1" ${executedCopy}\necho done`,);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, params: { a: 1, }, binary: stub, },);
  expect(result.ok,).toBe(true,);
  if (!result.ok) { return; }
  expect(result.stdout.trim(),).toBe("done",);
  const argv = readLines(argvPath,);
  expect(argv[0],).not.toBe(recipe,);
  expect(argv.slice(1,),).toEqual(["--", '{"a":1}',],);
  expect(readFileSync(executedCopy,),).toEqual(readFileSync(recipe,),);
});

test("staged recipe is confined to the python app temp bucket", async () => {
  const stagePath = join(dir, "stage-path",);
  const stub = writeStub("stage.sh", `dirname "$1" > ${stagePath}\necho done`,);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(result.ok,).toBe(true,);
  const staged = readFileSync(stagePath, "utf8",).trim();
  expect(dirname(staged,),).toBe(appTmpRoot("python",),);
  expect(existsSync(staged,),).toBe(false,);
});

test("staged recipe is released when the python job fails", async () => {
  const stagePath = join(dir, "failed-stage-path",);
  const stub = writeStub("fail.sh", `dirname "$1" > ${stagePath}\nexit 3`,);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("failed",);
  const staged = readFileSync(stagePath, "utf8",).trim();
  expect(dirname(staged,),).toBe(appTmpRoot("python",),);
  expect(existsSync(staged,),).toBe(false,);
});

test("run executes in the workdir under its root", async () => {
  const stub = resolve(writeStub("pwd.sh", `pwd`,),);
  const recipe = resolve(writeRecipe(),);
  const root = resolve(TMP_ROOT,);
  const workdir = resolve(dir,);

  const result = await runPythonJob({ scriptPath: recipe, workdir, root, binary: stub, },);
  expect(result.ok,).toBe(true,);
  if (!result.ok) { return; }
  expect(result.stdout.trim(),).toBe(workdir,);
});

test("run resolves a relative workdir against its root, not the process cwd", async () => {
  const stub = resolve(writeStub("pwd-relative.sh", `pwd`,),);
  const recipe = resolve(writeRecipe(),);
  const root = resolve(dir,);
  mkdirSync(join(dir, "sub",), { recursive: true, },);
  const expected = resolve(root, "sub",);

  const relative = await runPythonJob({ scriptPath: recipe, workdir: "sub", root, binary: stub, },);
  expect(relative.ok,).toBe(true,);
  if (!relative.ok) { return; }
  expect(relative.stdout.trim(),).toBe(expected,);

  const absolute = await runPythonJob({ scriptPath: recipe, workdir: expected, root, binary: stub, },);
  expect(absolute.ok,).toBe(true,);
  if (!absolute.ok) { return; }
  expect(absolute.stdout.trim(),).toBe(expected,);
});

test("run refuses a non-python recipe without spawning", async () => {
  const result = await runPythonJob({ scriptPath: join(dir, "job.txt",), binary: join(dir, "never.sh",), },);
  expect(result,).toEqual({ ok: false, status: "invalid", message: "recipe must be a .py file", },);
});

test("run refuses a workdir outside its root", async () => {
  const recipe = writeRecipe();
  const result = await runPythonJob({
    scriptPath: recipe,
    workdir: resolve(dir, "..", "escape",),
    root: resolve(dir,),
    binary: join(dir, "never.sh",),
  },);

  expect(result,).toEqual({ ok: false, status: "invalid", message: "workdir is outside the configured root", },);
});

test("run refuses a workdir without a root", async () => {
  const recipe = writeRecipe();
  const result = await runPythonJob({
    scriptPath: recipe,
    workdir: resolve(dir,),
    binary: join(dir, "never.sh",),
  },);

  expect(result,).toEqual({ ok: false, status: "invalid", message: "workdir requires an operator-configured root", },);
});

test("run stamps the digest of recipe bytes, not the path", async () => {
  const argvPath = join(dir, "argv",);
  const stub = writeStub("digest.sh", `printf '%s\\n' "$@" > ${argvPath}\necho done`,);
  const recipe = writeRecipe();
  const first = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(first.ok,).toBe(true,);
  if (!first.ok || !first.provenance) { return; }

  const expected = createHash("sha256",).update(readFileSync(recipe,),).digest("hex",);
  expect(first.provenance.scriptDigest,).toBe(expected,);

  writeFileSync(recipe, "# changed recipe\n",);
  const second = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(second.ok,).toBe(true,);
  if (!second.ok || !second.provenance) { return; }
  expect(second.provenance.scriptDigest,).not.toBe(first.provenance.scriptDigest,);
});

test("run digests the bytes actually executed when the recipe is rewritten", async () => {
  const argvPath = join(dir, "argv",);
  const recipe = writeRecipe();
  const original = readFileSync(recipe,);
  const stub = writeStub(
    "rewrite.sh",
    `printf '%s\\n' "$@" > ${argvPath}\nprintf '%s\\n' '# rewritten mid-run' > ${recipe}\ncat "$1"`,
  );

  const result = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(result.ok,).toBe(true,);
  if (!result.ok || !result.provenance) { return; }
  expect(result.provenance.scriptDigest,).toBe(createHash("sha256",).update(original,).digest("hex",),);
  expect(result.stdout,).toBe(original.toString("utf8",),);
  expect(readFileSync(recipe, "utf8",),).toBe("# rewritten mid-run\n",);
});

test("timeout kills the process group and releases the instance lock", async () => {
  // The stub writes a done-marker only if it survives 30s. The job times out
  // at 60ms; the marker staying absent after the run PROVES the process group
  // was killed (a hung or waited-out kill would let the stub finish and
  // write it). No wall-clock duration is asserted.
  const markerPath = join(dir, "done-marker",);
  const stub = writeStub("holder.sh", `( sleep 30 && echo done > ${markerPath} ) &\nsleep 30`,);
  const recipe = writeRecipe();

  const first = await runPythonJob({ scriptPath: recipe, binary: stub, timeoutMs: 60, instanceId: "held", },);
  expect(existsSync(markerPath,),).toBe(false,);
  expect(first.ok,).toBe(false,);
  if (first.ok) { return; }
  expect(first.status,).toBe("timeout",);

  const second = await runPythonJob({
    scriptPath: recipe,
    binary: writeStub("ok.sh", `echo done`,),
    timeoutMs: 1_000,
    instanceId: "held",
  },);

  expect(second.ok,).toBe(true,);
});

test("run reports a missing binary as unavailable with the spawn reason", async () => {
  const result = await runPythonJob({ scriptPath: writeRecipe(), binary: join(dir, "absent-python",), },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("unavailable",);
  expect(result.message,).toContain("Cannot start python:",);
  expect(result.message,).not.toContain("exited with unknown",);
});

test("run refuses a symlinked workdir pointing outside its root", async () => {
  const outside = mkdtempSync(join(TMP_ROOT, "outside-",),);
  try {
    symlinkSync(resolve(outside,), join(dir, "escape",),);
    const result = await runPythonJob({
      scriptPath: writeRecipe(),
      workdir: resolve(dir, "escape",),
      root: resolve(dir,),
      binary: join(dir, "never.sh",),
    },);

    expect(result,).toEqual({ ok: false, status: "invalid", message: "workdir is outside the configured root", },);
  } finally {
    rmSync(outside, { recursive: true, force: true, },);
  }
});

test("run refuses a recipe symlinked outside its root", async () => {
  const outside = mkdtempSync(join(TMP_ROOT, "outside-recipe-",),);
  try {
    const outsideRecipe = join(outside, "secret.py",);
    writeFileSync(outsideRecipe, "print('outside')\n",);
    symlinkSync(resolve(outsideRecipe,), join(dir, "linked.py",),);
    const result = await runPythonJob({
      scriptPath: join(dir, "linked.py",),
      root: resolve(dir,),
      binary: join(dir, "never.sh",),
    },);

    expect(result,).toEqual({ ok: false, status: "invalid", message: "recipe is outside the configured root", },);
  } finally {
    rmSync(outside, { recursive: true, force: true, },);
  }
});

test("run refuses an unreadable recipe without spawning", async () => {
  const argvPath = join(dir, "never-spawned",);
  const stub = writeStub("never.sh", `printf '%s\\n' "$@" > ${argvPath}`,);
  const recipe = join(dir, "missing.py",);

  const result = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("invalid",);
  expect(result.message,).toContain("Cannot read recipe:",);
  expect(existsSync(argvPath,),).toBe(false,);
});

test("run reports the stderr tail on failure", async () => {
  const stub = writeStub("fail.sh", `echo 'traceback boom' >&2\nexit 3`,);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, binary: stub, },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("failed",);
  expect(result.message,).toContain("traceback boom",);
});

test("jobs for one instance serialize FIFO", async () => {
  const log = join(dir, "order",);
  const stub = writeStub("slow-run.sh", `echo "start $3" >> ${log}\nsleep 0.3\necho "end $3" >> ${log}`,);
  const recipe = writeRecipe();

  const [first, second,] = await Promise.all([
    runPythonJob({ scriptPath: recipe, params: { n: "A", }, binary: stub, instanceId: "i", },),
    runPythonJob({ scriptPath: recipe, params: { n: "B", }, binary: stub, instanceId: "i", },),
  ],);

  expect(first.ok && second.ok,).toBe(true,);
  expect(readLines(log,),).toEqual([
    'start {"n":"A"}',
    'end {"n":"A"}',
    'start {"n":"B"}',
    'end {"n":"B"}',
  ],);
});

test("parse drops lines without the marker", () => {
  expect(parsePythonCapabilities("nothing\n",),).toBeNull();
  expect(parsePythonCapabilities("PY_CAP=not json\n",),).toBeNull();
  expect(parsePythonCapabilities('PY_CAP={"version":""}\n',),).toBeNull();
  expect(parsePythonCapabilities('PY_CAP={"version":"3.11.9"}\nnoise\n',),).toEqual({
    version: "3.11.9",
    supported: true,
  },);
});

test("run uses the venv interpreter when provisioned", async () => {
  const venv = join(dir, "venv",);
  mkdirSync(join(venv, "bin",), { recursive: true, },);
  const argvPath = join(dir, "argv",);
  const stub = writeStub("venv-python", `printf '%s\\n' "$@" > ${argvPath}\necho ok`,);
  renameSync(stub, join(venv, "bin", "python",),);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, venvPath: venv, },);
  expect(result.ok,).toBe(true,);
  expect(result.provenance?.binary,).toBe(join(venv, "bin", "python",),);
  const argv = readLines(argvPath,);
  expect(argv[0],).not.toBe(recipe,);
  expect(argv.slice(1,),).toEqual(["--", "{}",],);
});

test("run rejects a venv without an interpreter", async () => {
  const recipe = writeRecipe();
  const result = await runPythonJob({ scriptPath: recipe, venvPath: join(dir, "novenv",), },);
  expect(result,).toEqual({
    ok: false,
    status: "invalid",
    message: `venv python not found at ${join(dir, "novenv", "bin", "python",)} or ${
      join(dir, "novenv", "Scripts", "python.exe",)
    }`,
  },);
});

test("probe reports unavailable for a venv without an interpreter", async () => {
  const result = await probePython({ venvPath: join(dir, "novenv",), timeoutMs: 2_000, },);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.status,).toBe("unavailable",);
  expect(result.message,).toContain("venv python not found",);
});

test("probe resolves a Windows Scripts/python.exe venv layout", async () => {
  const venv = join(dir, "winvenv-probe",);
  mkdirSync(join(venv, "Scripts",), { recursive: true, },);
  const stub = writeStub("venv-probe.sh", `echo 'PY_CAP={"version":"3.11.0"}'`,);
  renameSync(stub, join(venv, "Scripts", "python.exe",),);

  const result = await probePython({ venvPath: venv, timeoutMs: 2_000, },);
  expect(result.ok,).toBe(true,);
  if (!result.ok) { return; }
  expect(result.info.version,).toBe("3.11.0",);
  expect(result.provenance.binary,).toBe(join(venv, "Scripts", "python.exe",),);
});

test("run resolves a Windows Scripts/python.exe venv layout", async () => {
  const venv = join(dir, "winvenv",);
  mkdirSync(join(venv, "Scripts",), { recursive: true, },);
  const stub = writeStub("venv-python", "echo ok",);
  renameSync(stub, join(venv, "Scripts", "python.exe",),);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, venvPath: venv, },);
  expect(result.ok,).toBe(true,);
  expect(result.provenance?.binary,).toBe(join(venv, "Scripts", "python.exe",),);
});

test("run prefers bin/python over Scripts/python.exe when both exist", async () => {
  const venv = join(dir, "bothvenv",);
  mkdirSync(join(venv, "bin",), { recursive: true, },);
  mkdirSync(join(venv, "Scripts",), { recursive: true, },);
  const posixStub = writeStub("posix-python", "echo ok",);
  renameSync(posixStub, join(venv, "bin", "python",),);
  const wrongStub = writeStub("wrong-python", "exit 9",);
  renameSync(wrongStub, join(venv, "Scripts", "python.exe",),);
  const recipe = writeRecipe();

  const result = await runPythonJob({ scriptPath: recipe, venvPath: venv, },);
  expect(result.ok,).toBe(true,);
  expect(result.provenance?.binary,).toBe(join(venv, "bin", "python",),);
});
