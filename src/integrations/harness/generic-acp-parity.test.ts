// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ACP parity surface (fake RPC only): auth descriptors from initialize,
 * advertised slash commands on session start/load, spec `logout` gating, and
 * bounded structured prompt content alongside legacy string prompts.
 *
 * Resource contract (parallel-safe): each test owns a fresh fake server in a
 * unique mkdtemp dir (no ports) and a fresh adapter; both are reaped in
 * afterEach, including failure paths.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { type HarnessAcpSessionInfo, } from "./adapter-types";
import { type FakeAcpLogEntry, type FakeAcpServer, startFakeAcp, } from "./fake-acp-server";
import { OpenCodeAcpAdapter, } from "./opencode";

/** Servers started by the current test. */
const servers: FakeAcpServer[] = [];
/** Adapters created by the current test. */
const adapters: OpenCodeAcpAdapter[] = [];

afterEach(() => {
  while (adapters.length > 0) { adapters.pop()?.close(); }
  while (servers.length > 0) { servers.pop()?.stop(); }
},);

/** Start a fixture, registering it for teardown. */
function serve(env: Record<string, string> = {},): FakeAcpServer {
  const server = startFakeAcp(env,);
  servers.push(server,);
  return server;
}

/** Create an adapter for a fixture, registering it for teardown. */
function adapterFor(server: FakeAcpServer, terminalAuth = false,): OpenCodeAcpAdapter {
  const adapter = new OpenCodeAcpAdapter({
    command: server.argv,
    requestTimeoutMs: 4000,
    ...(terminalAuth ? { terminalAuth: true, } : {}),
  },);

  adapters.push(adapter,);
  return adapter;
}

/** First observation of one kind, or undefined when the fixture never logged it. */
function observed(server: FakeAcpServer, name: FakeAcpLogEntry["event"],): FakeAcpLogEntry | undefined {
  return server.readLog().find((entry,) => entry.event === name);
}

describe("GenericAcpAdapter parity surface (fake RPC)", () => {
  it("captures only stable auth descriptors from initialize", async () => {
    const server = serve({
      FAKE_AUTH_METHODS: JSON.stringify([
        {
          id: "agent-login",
          name: "Agent login",
          description: "Sign in",
          type: "agent",
          args: ["--token", "secret-witness",],
          env: { TOKEN: "secret-witness", },
        },
        { id: "term-login", name: "Terminal login", type: "terminal", },
      ],),
    },);

    const adapter = adapterFor(server,);
    await adapter.enumerateModels();

    const info: HarnessAcpSessionInfo = adapter.sessionInfo();
    expect(info.authMethods,).toEqual([
      { id: "agent-login", name: "Agent login", description: "Sign in", type: "agent", },
      { id: "term-login", name: "Terminal login", description: null, type: "terminal", },
    ],);

    expect(JSON.stringify(info,),).not.toContain("secret-witness",);
    expect(info.logoutSupported,).toBe(false,);
  });

  it("authenticates with the advertised agent method, never a terminal one", async () => {
    const server = serve({
      FAKE_AUTH_METHODS: JSON.stringify([
        { id: "term-login", name: "Terminal", type: "terminal", },
        { id: "agent-login", name: "Agent", type: "agent", },
      ],),
    },);

    await adapterFor(server, true,).authenticate();

    const call = observed(server, "authenticate",);
    if (call?.event !== "authenticate") { throw new Error("expected an authenticate observation",); }
    expect(call.methodId,).toBe("agent-login",);
  });

  it("gates logout on the advertised capability", async () => {
    const denied = serve();
    await expect(adapterFor(denied,).logout(),).rejects.toMatchObject({ kind: "auth", },);
    expect(observed(denied, "logout",),).toBeUndefined();

    const allowed = serve({ FAKE_LOGOUT: "1", },);
    await adapterFor(allowed,).logout();
    expect(observed(allowed, "logout",)?.event,).toBe("logout",);
  });

  it("captures the agent's slash-command catalog on start and load", async () => {
    const catalog = [{ name: "compact", description: "Summarize", input: { hint: "focus", }, },];
    const server = serve({
      FAKE_AVAILABLE_COMMANDS: JSON.stringify(catalog,),
      FAKE_CAPABILITIES: JSON.stringify({ loadSession: true, },),
    },);

    const adapter = adapterFor(server,);
    await adapter.enumerateModels();

    const expected = [{ name: "compact", description: "Summarize", hint: "focus", },];
    expect(adapter.sessionInfo().availableCommands,).toEqual(expected,);
    await adapter.loadSession("fake-session-1",);
    expect(adapter.sessionInfo().availableCommands,).toEqual(expected,);
  });

  it("sends a string prompt as one text block and structured blocks verbatim", async () => {
    const server = serve({ FAKE_LOG_PROMPT: "1", },);
    const adapter = adapterFor(server,);
    await adapter.prompt("plain text",);

    const first = observed(server, "prompt",);
    if (first?.event !== "prompt") { throw new Error("expected a prompt observation",); }
    expect(first.blocks,).toEqual([{ type: "text", text: "plain text", },],);

    await adapter.prompt([
      { type: "text", text: "look at this", },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png", },
    ],);

    const blocks = server.readLog()
      .filter((entry,): entry is Extract<FakeAcpLogEntry, { event: "prompt" }> => entry.event === "prompt")
      .at(-1,)?.blocks;

    expect(blocks,).toHaveLength(2,);
    expect(blocks?.[1],).toEqual({ type: "image", dataBytes: 8, mimeType: "image/png", },);
  });

  it("rejects unsupported and oversized blocks before they reach the wire", async () => {
    const server = serve({ FAKE_LOG_PROMPT: "1", },);
    const adapter = adapterFor(server,);
    await expect(adapter.prompt([{ type: "audio", data: "x", mimeType: "audio/wav", },] as never,),)
      .rejects.toMatchObject({ kind: "prompt", },);

    await expect(adapter.prompt([{ type: "text", text: "x".repeat(200_001,), },],),)
      .rejects.toMatchObject({ kind: "prompt", },);

    expect(server.readLog().filter((entry,) => entry.event === "prompt"),).toHaveLength(0,);
  });
});
