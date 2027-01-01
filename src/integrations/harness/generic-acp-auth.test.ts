// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ACP auth regressions (fake RPC only — no vendor process, no network):
 * the default handshake stays byte-identical, terminal auth is opt-in,
 * ACP's `auth_required` error becomes a credential-free typed error, and the
 * login-only `authenticate` request is sent only on the opted-in path.
 *
 * Resource contract (parallel-safe): every test owns a fresh fake server in
 * a unique mkdtemp dir (no ports) and a fresh adapter; both are reaped in
 * afterEach, including failure paths.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { type ChildProcess, spawn, } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { ACP_AUTH_REQUIRED_REASON, } from "./acp-auth-required";
import { HarnessAcpError, } from "./adapter-types";
import { OpenCodeAcpAdapter, } from "./opencode";

/** A witness in the simulated wire error — it must never reach the caller. */
const WIRE_MARKER = "wire-marker-1205";

/** A second witness (credential-shaped) — likewise never echoed. */
const WIRE_SECRET = "sk-leak-witness-1205";

/** Tiny fake ACP server: answers the handshake and optionally injects an ACP auth_required error. */
const SCRIPT = String.raw`
const fsmod = require("node:fs");
const pathmod = require("node:path");
const logPath = pathmod.join(__dirname, "calls.jsonl");
const log = (o) => { try { fsmod.appendFileSync(logPath, JSON.stringify(o) + "\n"); } catch {} };
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const failMethod = process.env.AUTH_FAIL_METHOD || "";
const marker = process.env.WIRE_MARKER || "";
const secret = process.env.WIRE_SECRET || "";
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    log({ method: m.method, params: m.params });
    if (m.id === undefined) continue;
    if (m.method === failMethod) {
      send({ jsonrpc: "2.0", id: m.id, error: {
        code: -32000,
        message: "Authentication required: " + marker + secret,
        data: { marker, token: secret, argv: ["opencode", marker, "--token", secret] },
      } });
    } else if (m.method === "initialize") {
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, capabilities: {} } });
    } else if (m.method === "session/new") {
      send({ jsonrpc: "2.0", id: m.id, result: {
        sessionId: "fake-s",
        configOptions: [{ id: "model", type: "select", options: [{ value: "opencode/m" }] }],
      } });
    } else {
      send({ jsonrpc: "2.0", id: m.id, result: {} });
    }
  }
});
`;

/** One observed client request. */
interface Call {
  method?: string;
  params?: unknown;
}

/** A started fake RPC server; `argv` feeds the adapter, `stop()` reaps it. */
interface FakeRpc {
  argv: string[];
  calls(): Call[];
  stop(): void;
}

/** Start one fake RPC server with per-instance behavior baked into its script. */
function startFake(env: Record<string, string>,): FakeRpc {
  const dir = mkdtempSync(join(tmpdir(), "acp-auth-",),);
  const script = join(dir, "fake.cjs",);
  const prelude = Object.entries(env,)
    .map(([key, value,],) => `process.env[${JSON.stringify(key,)}] = ${JSON.stringify(value,)};`)
    .join("\n",);

  writeFileSync(script, prelude + "\n" + SCRIPT,);
  const child: ChildProcess = spawn(process.execPath, [script,], { stdio: ["pipe", "pipe", "pipe",], },);
  return {
    argv: [process.execPath, script,],
    calls(): Call[] {
      try {
        return readFileSync(join(dir, "calls.jsonl",), "utf8",)
          .split("\n",)
          .filter((line,) => line.trim() !== "")
          .map((line,) => JSON.parse(line,) as Call);
      } catch {
        return []; // A fresh fixture has not logged anything yet.
      }
    },
    stop(): void {
      child.kill("SIGKILL",);
      rmSync(dir, { recursive: true, force: true, },);
    },
  };
}

/** Servers started by the current test. */
const live: FakeRpc[] = [];
/** Adapters created by the current test. */
const adapters: OpenCodeAcpAdapter[] = [];

afterEach(() => {
  while (adapters.length > 0) { adapters.pop()?.close(); }
  while (live.length > 0) { live.pop()?.stop(); }
},);

/** Start a fixture, registering it for teardown. */
function serve(env: Record<string, string> = {},): FakeRpc {
  const fake = startFake({ WIRE_MARKER: WIRE_MARKER, WIRE_SECRET: WIRE_SECRET, ...env, },);
  live.push(fake,);
  return fake;
}

/** Create an adapter for a fixture, registering it for teardown. */
function makeAdapter(fake: FakeRpc, terminalAuth = false,): OpenCodeAcpAdapter {
  const adapter = new OpenCodeAcpAdapter({
    command: fake.argv,
    requestTimeoutMs: 4000,
    ...(terminalAuth ? { terminalAuth: true, } : {}),
  },);

  adapters.push(adapter,);
  return adapter;
}

describe("GenericAcpAdapter auth surface (fake RPC)", () => {
  it("keeps the default handshake unchanged", async () => {
    const fake = serve();
    await makeAdapter(fake,).enumerateModels();

    const params = fake.calls().find((call,) => call.method === "initialize")?.params;
    expect(params,).toEqual({
      protocolVersion: 1,
      clientInfo: { name: "loop-lore", version: "1", },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false, },
        elicitation: { form: {}, },
      },
    },);
  });

  it("advertises auth.terminal only when opted in", async () => {
    const fake = serve();
    await makeAdapter(fake, true,).enumerateModels();

    const params = fake.calls().find((call,) => call.method === "initialize")?.params as
      | { clientCapabilities?: unknown }
      | undefined;

    expect(params?.clientCapabilities,).toEqual({
      fs: { readTextFile: false, writeTextFile: false, },
      elicitation: { form: {}, },
      auth: { terminal: true, },
    },);
  });

  it("maps auth_required from initialize to a typed actionable error", async () => {
    const fake = serve({ AUTH_FAIL_METHOD: "initialize", },);
    const error = await makeAdapter(fake,).enumerateModels().catch((e: unknown,) => e);

    expect(error,).toBeInstanceOf(HarnessAcpError,);
    expect(error,).toMatchObject({ kind: "auth_required", },);
    expect((error as Error).message,).toBe(ACP_AUTH_REQUIRED_REASON,);
    expect((error as HarnessAcpError).name,).toBe("HarnessAcpError",);
    expect((error as Error).message,).not.toContain(WIRE_SECRET,);
    expect((error as HarnessAcpError).cause,).toBeUndefined();
    expect(JSON.stringify(error,),).not.toContain(WIRE_SECRET,);
  });

  it("maps auth_required from session/new to a typed actionable error", async () => {
    const fake = serve({ AUTH_FAIL_METHOD: "session/new", },);
    const error = await makeAdapter(fake,).enumerateModels().catch((e: unknown,) => e);

    expect(error,).toMatchObject({ kind: "auth_required", },);
    expect((error as Error).message,).toBe(ACP_AUTH_REQUIRED_REASON,);
    expect((error as Error).message,).not.toContain(WIRE_SECRET,);
  });

  it("maps auth_required from session/prompt to a typed actionable error", async () => {
    const fake = serve({ AUTH_FAIL_METHOD: "session/prompt", },);
    const error = await makeAdapter(fake,).prompt("hello",).catch((e: unknown,) => e);

    expect(error,).toMatchObject({ kind: "auth_required", },);
    expect((error as Error).message,).toBe(ACP_AUTH_REQUIRED_REASON,);
    expect((error as Error).message,).not.toContain(WIRE_SECRET,);
  });

  it("never sends authenticate without the opt-in", async () => {
    const fake = serve();
    await expect(makeAdapter(fake,).authenticate(),).rejects.toMatchObject({ kind: "auth_required", },);
    expect(fake.calls().some((call,) => call.method === "authenticate"),).toBe(false,);
  });

  it("sends only the login method id on the opted-in path", async () => {
    const fake = serve();
    await makeAdapter(fake, true,).authenticate();

    const call = fake.calls().find((item,) => item.method === "authenticate");
    expect(call?.params,).toEqual({ methodId: "opencode-login", },);
    expect(JSON.stringify(call?.params,),).not.toContain(WIRE_SECRET,);
  });
});
