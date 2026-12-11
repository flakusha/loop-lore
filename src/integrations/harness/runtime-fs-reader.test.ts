// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The `fs/read_text_file` bridge the composed runtime hands a profile: a read
 * is confined to the profile's sandbox root, and a refusal reaches the agent
 * as a typed JSON-RPC error — never as a raw filesystem error.
 *
 * Resource contract (parallel-safe): every test owns a fresh fixture
 * subprocess (startFakeAcp: unique mkdtemp dir, no ports — the fixture's
 * behaviour rides its own script file, so no process env is mutated), its own
 * mkdtemp sandbox root, and its own runtime INSTANCE (createHarnessRuntime —
 * never the process-global harness runtime singleton). All of it is reaped in
 * afterEach, including failure paths. The fixture log is read before the
 * server is stopped (stop removes its dir). The admin-settings store is
 * process-shared, so it is reset before and after every case: the file starts
 * from an UNSEEDED store whatever the cross-file order is.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { resetHarnessAdminSettings, } from "./admin-settings";
import { type FakeAcpLogEntry, type FakeAcpServer, startFakeAcp, } from "./fake-acp-server";
import { createHarnessRuntime, type HarnessRuntime, } from "./runtime";

/** Servers started by the current test; reaped after each. */
const live: FakeAcpServer[] = [];
/** Temp dirs created by the current test; removed after each. */
const dirs: string[] = [];
/** Runtimes composed by the current test; closed after each. */
const runtimes: HarnessRuntime[] = [];

/** Start a fixture and register it for teardown. */
function serve(env: Parameters<typeof startFakeAcp>[0],): FakeAcpServer {
  const server = startFakeAcp(env,);
  live.push(server,);
  return server;
}

/** A temp dir removed after the test. */
function tempDir(prefix: string,): string {
  const dir = mkdtempSync(join(tmpdir(), prefix,),);
  dirs.push(dir,);
  return dir;
}

/** The read the fixture observed. */
function readEntry(
  log: FakeAcpLogEntry[],
): Extract<FakeAcpLogEntry, { event: "read_text" }> | undefined {
  return log.find((item,): item is Extract<FakeAcpLogEntry, { event: "read_text" }> => item.event === "read_text");
}

/** Compose a runtime whose only profile runs in the given sandbox root. */
function runtimeFor(root: string, server: FakeAcpServer,): HarnessRuntime {
  const runtime = createHarnessRuntime({
    acp: {
      enabled: true,
      profiles: [{ name: "p", command: server.argv, tiers: {}, sandboxRoot: root, },],
    },
  },);

  runtimes.push(runtime,);
  return runtime;
}

beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(async () => {
  resetHarnessAdminSettings();

  for (const runtime of runtimes.splice(0,)) {
    runtime.registry.connection("p",)?.close();
  }

  while (live.length > 0) { live.pop()?.stop(); }
  while (dirs.length > 0) { rmSync(dirs.pop()!, { recursive: true, force: true, },); }
},);

describe("harness runtime fs/read_text_file bridge (fake ACP fixture)", () => {
  it("serves a file inside the profile's sandbox root", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const file = join(root, "note.txt",);
    writeFileSync(file, "inside the sandbox", "utf8",);
    const server = serve({ FAKE_MODELS: "m", FAKE_READ_FILE: file, },);
    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({ content: "inside the sandbox", },);
  });

  it("answers only the requested line range", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const file = join(root, "note.txt",);
    writeFileSync(file, "one\ntwo\nthree\nfour\n", "utf8",);
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_READ_FILE: file,
      FAKE_READ_FILE_LINE: "2",
      FAKE_READ_FILE_LIMIT: "2",
    },);

    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({ content: "two\nthree", },);
  });

  it("advertises the read capability the reader backs", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const server = serve({ FAKE_MODELS: "m", FAKE_LOG_PARAMS: "1", },);
    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("hello",);

    const initialize = server.readLog().find((item,): item is Extract<
      FakeAcpLogEntry,
      { event: "initialize" }
    > => item.event === "initialize");

    const capabilities = initialize?.params.clientCapabilities as { fs?: { readTextFile?: boolean } } | undefined;

    expect(capabilities?.fs?.readTextFile,).toBe(true,);
  });

  it("refuses an oversized file instead of silently truncating it", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const file = join(root, "big.txt",);
    writeFileSync(file, "x".repeat(1024 * 1024 + 1,), "utf8",);
    const server = serve({ FAKE_MODELS: "m", FAKE_READ_FILE: file, },);
    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    const content = readEntry(server.readLog(),)?.content as { error?: { code: number; message: string } };
    expect(content?.error?.code,).toBe(-32000,);
    expect(content?.error?.message,).toContain("over the 1048576-byte fs/read_text_file limit",);
  });

  it("answers a missing file with a typed error, never a raw filesystem error", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const server = serve({ FAKE_MODELS: "m", FAKE_READ_FILE: join(root, "absent.txt",), },);
    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({
      error: { code: -32000, message: "the requested file could not be read", },
    },);
  });

  it("refuses a path outside the sandbox root with a typed error", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const outside = join(tempDir("harness-acp-outside-",), "secret.txt",);
    writeFileSync(outside, "not yours", "utf8",);
    const server = serve({ FAKE_MODELS: "m", FAKE_READ_FILE: outside, },);
    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({
      error: { code: -32000, message: "path is outside the sandbox root", },
    },);
  });

  it("answers a CRLF range with the file's own terminator", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const file = join(root, "note.txt",);
    writeFileSync(file, "one\r\ntwo\r\nthree\r\n", "utf8",);
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_READ_FILE: file,
      FAKE_READ_FILE_LINE: "2",
      FAKE_READ_FILE_LIMIT: "2",
    },);

    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({ content: "two\r\nthree", },);
  });

  it("addresses a lone-CR file by line", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const file = join(root, "note.txt",);
    writeFileSync(file, "one\rtwo\rthree", "utf8",);
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_READ_FILE: file,
      FAKE_READ_FILE_LINE: "2",
      FAKE_READ_FILE_LIMIT: "1",
    },);

    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({ content: "two", },);
  });

  it("slices a file with no trailing newline", async () => {
    const root = tempDir("harness-acp-sandbox-",);
    const file = join(root, "note.txt",);
    writeFileSync(file, "one\ntwo\nthree", "utf8",);
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_READ_FILE: file,
      FAKE_READ_FILE_LINE: "2",
      FAKE_READ_FILE_LIMIT: "2",
    },);

    const runtime = runtimeFor(root, server,);

    await runtime.registry.ensureProbed("p",);
    await runtime.registry.connection("p",)?.prompt("read it",);

    expect(readEntry(server.readLog(),)?.content,).toEqual({ content: "two\nthree", },);
  });
});
