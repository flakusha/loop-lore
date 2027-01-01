// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Lazy spawn, initialize handshake and session/new for one ACP connection. */

import { getChildLogger, } from "../../logger";
import { advertisesLogout, toAuthMethods, } from "./acp-auth";
import { toAcpError, } from "./acp-base";
import { resolveAdditionalDirectories, } from "./acp-content";
import { AcpServerRequests, } from "./acp-server-requests";
import { narrowSessionUpdate, } from "./acp-session-update";
import { HarnessAcpError, } from "./adapter-types";
import { JsonRpcProcess, JsonRpcRequestError, } from "./jsonrpc-process";
import { McpOverAcpBridge, } from "./mcp-over-acp";
import { TerminalBridge, } from "./terminal-bridge";

/** ACP protocol version requested when a flavor does not configure one. */
const DEFAULT_PROTOCOL_VERSION = 1;

export abstract class AcpSessionTransport extends AcpServerRequests {
  /** Terminate the underlying process. Idempotent. */
  close(): void {
    this.rpc?.close();
    this.dropTransportState();
  }

  /**
   * Forget the transport and memoized session, withdrawing any parked
   * permission ask. Shared by close() and the child-exit path so a dying
   * child and a deliberate close behave identically.
   */
  private dropTransportState(): void {
    this.terminal?.close();
    this.terminal = null;
    this.mcp = null;
    this.rpc = null;
    this.session = null;
    this.version = null;
    this.agentCapabilities = {};
    this.authMethods = [];
    this.availableCommands = [];
    this.logoutSupported = false;
    const parked = this.permission !== null;
    this.permission = null;
    if (parked) { this.opts.onPermissionWithdrawn?.(); }
  }

  /**
   * Ensure the transport is up without establishing a session: list/resume/
   * load run against a REMEMBERED id, so they must not mint a fresh one.
   * @throws {HarnessAcpError} on spawn/initialize failure
   */
  protected override async ensureTransport(): Promise<void> {
    if (!this.rpc) { await this.ensureSession(); }
  }

  /**
   * Ensure the process is spawned and the session established.
   * @returns sessionId plus the session/new response (for configOptions).
   * @throws {HarnessAcpError} on spawn/initialize/session failure
   */
  protected override async ensureSession(): Promise<{ sessionId: string; options: unknown }> {
    if (this.session) { return this.session; }

    this.rpc = new JsonRpcProcess({
      command: this.opts.command,
      cwd: this.opts.cwd,
      sandboxRoot: this.opts.sandboxRoot,
      bwrapPath: this.opts.bwrapPath,
      // The mount PATH travels to the child; a secret VALUE never does. A
      // thread child also starts from the minimal env, so it never inherits
      // the SERVER's provider credentials.
      env: this.opts.thread?.env,
      minimalEnv: this.opts.thread !== undefined,
      requestTimeoutMs: this.opts.requestTimeoutMs,
      onExit: () => {
        // Zombie-session gap: a child dying mid-session must not leave the
        // memoized session bound to a dead transport — the next adapter call
        // respawns a fresh child and session instead of surfacing
        // "connection closed" forever.
        this.dropTransportState();
      },
      onRequest: (method, params,) => this.handleServerRequest(method, params,),
      onNotification: (method, params,) => this.handleSessionUpdate(method, params,),
    },);

    // Advertise terminal only where a handler exists and a root confines it.
    this.terminal = this.opts.sandboxRoot === undefined
      ? null
      : new TerminalBridge({
        sandboxRoot: this.opts.sandboxRoot,
        // T-01: refuse PTY spawn in plan mode (no tool execution).
        allowCreate: () => this.modeId !== "plan" && this.opts.mode !== "plan",
        ...this.opts.terminal,
        // The turn budget, never a terminal-ceiling override.
        countRequest: this.opts.countRequest,
      },);

    this.mcp = this.opts.mcp === undefined ? null : new McpOverAcpBridge(this.opts.mcp,);

    try {
      const requestedVersion = this.opts.protocolVersion ?? DEFAULT_PROTOCOL_VERSION;
      if (!Number.isInteger(requestedVersion,) || requestedVersion < 1) {
        throw new HarnessAcpError("initialize", `invalid requested protocolVersion: ${requestedVersion}`,);
      }

      const init = await this.rpc.request("initialize", {
        protocolVersion: requestedVersion,
        clientInfo: { name: "loop-lore", version: "1", },
        // Capabilities are advertised only when a handler exists: an omitted
        // bridge reads as UNSUPPORTED, so a bridge without a handler must
        // never be advertised.
        clientCapabilities: {
          fs: {
            readTextFile: this.opts.readTextFile !== undefined,
            writeTextFile: this.opts.writeTextFile !== undefined,
          },
          elicitation: { form: {}, },
          ...(this.terminal ? { terminal: true, } : {}),
          ...(this.opts.terminalAuth ? { auth: { terminal: true, }, } : {}),
        },
      },) as {
        protocolVersion?: unknown;
        capabilities?: unknown;
        agentCapabilities?: unknown;
        authMethods?: unknown;
      } | null;

      // The agent's answer is authoritative: v2-only methods are gated on
      // what it selected AND advertised, never on what we requested.
      const chosen = init && typeof init.protocolVersion === "number" && Number.isInteger(init.protocolVersion,)
        ? init.protocolVersion
        : requestedVersion;

      if (chosen !== 1 && chosen !== 2) {
        throw new HarnessAcpError("initialize", `unsupported ACP protocol version: ${chosen}`,);
      }

      this.version = chosen;
      this.agentCapabilities = init && typeof init.capabilities === "object" && init.capabilities !== null
        ? init.capabilities as Record<string, unknown>
        : {};

      this.authMethods = toAuthMethods(init?.authMethods,);
      this.logoutSupported = advertisesLogout(init,);

      // Absolute roots ride `session/new`; a relative entry is rejected
      // locally before the request goes out.
      const additionalDirectories = resolveAdditionalDirectories(this.opts.additionalDirectories,);
      const session = await this.rpc.request("session/new", {
        cwd: this.opts.cwd ?? process.cwd(),
        mcpServers: this.opts.mcpServers ?? [],
        ...(additionalDirectories.length > 0 ? { additionalDirectories, } : {}),
      },) as {
        sessionId?: unknown;
      };

      if (typeof session.sessionId !== "string" || session.sessionId === "") {
        throw new HarnessAcpError("session", "session/new returned no sessionId",);
      }

      this.session = { sessionId: session.sessionId as string, options: session, };
      return this.session;
    } catch (error) {
      const kind = error instanceof JsonRpcRequestError &&
          (error.message.includes("spawn",) || error.message.includes("Executable not found",))
        ? "spawn"
        : error instanceof HarnessAcpError
        ? error.kind
        : "initialize";

      this.close();
      throw toAcpError(kind, error,);
    }
  }

  /** Fold one `session/update` notification into commands, usage or transcript. */
  private handleSessionUpdate(method: string, params: unknown,): void {
    if (method !== "session/update") { return; }
    const foreign = this.foreignSessionId(params,);
    if (foreign !== null) {
      getChildLogger("harness-acp",)?.warn("harness session update for another session ignored", {
        sessionId: foreign,
      },);

      return;
    }

    for (const event of narrowSessionUpdate(params,)) {
      if (event.type === "commands") {
        this.availableCommands = event.commands;
        continue;
      }

      if (event.type === "usage") {
        this.noteUsage({ costUsd: event.costUsd, used: event.used, size: event.size, },);
        continue;
      }

      this.transcript.append(event,);
    }
  }
}
