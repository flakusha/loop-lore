// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared state, validation helpers and wire-error mapping for the generic ACP
 * engine. Every slice extends this base so one connection's state lives once.
 */

import { asError, } from "../../utils";
import { ACP_AUTH_REQUIRED_REASON, isAcpAuthRequired, } from "./acp-auth-required";
import { type HarnessAvailableCommand, } from "./acp-session-update";
import {
  HarnessAcpError,
  type HarnessAdapterCommandOptions,
  type HarnessAuthMethod,
  type HarnessUsageReport,
  type PendingPermission,
} from "./adapter-types";
import { JsonRpcProcess, JsonRpcRequestError, } from "./jsonrpc-process";
import { McpOverAcpBridge, } from "./mcp-over-acp";
import { TerminalBridge, } from "./terminal-bridge";
import { TurnTranscriptCollector, } from "./turn-transcript";

/**
 * Options shared by every generic-ACP harness adapter: the spawn command
 * plus the per-connection knobs declared on {@link HarnessAdapterCommandOptions}.
 */
export interface GenericAcpOptions extends HarnessAdapterCommandOptions {
  /** Spawn argv for the harness's ACP server. */
  command: string[];
  /**
   * Opt in to the terminal-auth capability: advertises
   * `clientCapabilities.auth.terminal`. Off by default; normal auth stays
   * out-of-band (vendor CLI login), so the handshake stays byte-identical
   * for every flavor.
   */
  terminalAuth?: boolean;
}

/**
 * The client's answer to an `elicitation/create` form ask: the human
 * decision through the permission-queue seam, with approve accepting and
 * deny declining. `content` stays omitted — the queue carries approve/deny,
 * never form values.
 */
export type ElicitationAnswer = { action: "accept" | "decline" | "cancel" };

/** Prompt-content ceilings, enforced before any block reaches the wire. */
export const MAX_FIELD_CHARS = 256;
export const MAX_TEXT_BYTES = 200_000;
export const MAX_DATA_CHARS = 600_000;
export const MAX_URI_CHARS = 2_048;
export const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;
export const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Narrow an unknown value to a plain record, or null. */
export function asRecord(value: unknown,): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

/** Narrow an unknown value to a plain non-array record, or null. */
export function asRecordNonArray(value: unknown,): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : null;
}

/** A non-empty string within `max` characters, or null. */
export function bounded(value: unknown, max: number,): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

/** A string within `max` UTF-8 bytes, or null. */
export function boundedBytes(value: unknown, max: number,): string | null {
  return typeof value === "string" && new TextEncoder().encode(value,).length <= max ? value : null;
}

/** A bounded base64 payload, or null. */
export function boundedData(value: unknown,): string | null {
  return typeof value === "string" && value.length <= MAX_DATA_CHARS && BASE64.test(value,) ? value : null;
}

/** Whether raw server-request params are an `elicitation/create` ask (it carries a `mode`; permission asks never do). */
export function isElicitationParams(params: unknown,): boolean {
  return typeof (params as { mode?: unknown } | null)?.mode === "string";
}

/** Map a transport error to the adapter's typed error; auth text is never echoed. */
export function toAcpError(kind: HarnessAcpError["kind"], error: unknown,): HarnessAcpError {
  if (isAcpAuthRequired(error,)) {
    return new HarnessAcpError("auth_required", ACP_AUTH_REQUIRED_REASON,);
  }

  if (error instanceof HarnessAcpError) { return error; }
  if (error instanceof JsonRpcRequestError) {
    return new HarnessAcpError(kind, error.message, { cause: error, },);
  }

  return new HarnessAcpError(kind, asError(error,).message ?? "unknown", { cause: error, },);
}

/** One `usage_update` note: reported cost plus optional context fill. */
export interface AcpUsageNote {
  costUsd: number | null;
  used?: number | null;
  size?: number | null;
}

/** State shared by every slice of one live ACP connection. */
export abstract class AcpBase {
  /** Config option id this harness uses for its model select. */
  protected abstract readonly modelConfigId: string;

  /** Transport; null before the lazy handshake and after close(). */
  protected rpc: JsonRpcProcess | null = null;
  protected session: { sessionId: string; options: unknown } | null = null;
  protected readonly opts: GenericAcpOptions;
  /** Everything the in-flight prompt streamed (text, reasoning, tool calls). */
  protected transcript = new TurnTranscriptCollector();
  /** The session's latest REPORTED cost (usage_update); null when none was reported. */
  protected sessionCostUsd: number | null = null;
  /** The cost reported DURING the in-flight turn; null when it reported none. */
  protected turnCostUsd: number | null = null;
  /** Latest reported context-window fill (usage_update `used`); null when unreported. */
  protected sessionContextUsed: number | null = null;
  /** Latest reported context-window size (usage_update `size`); null when unreported. */
  protected sessionContextSize: number | null = null;
  /** What the session's usage reports say about the harness's cost reporting. */
  protected usageState: "unknown" | "costing" | "costless" = "unknown";
  /** Resolver parked on the next usage notification of this session. */
  protected usageWaiter: (() => void) | null = null;
  /** Open server-originated permission request, when one awaits an outcome. */
  protected permission: {
    pending: PendingPermission;
    respond: (result: unknown,) => void;
  } | null = null;
  /** Resolves once the in-flight prompt request has been written to the wire; `cancel` orders on it. */
  protected promptDispatched: Promise<void> = Promise.resolve();
  /** The mode the session last confirmed via `session/set_mode`; null when never set. */
  protected modeId: string | null = null;
  /** Protocol version the agent selected at initialize; null before the handshake. */
  protected version: number | null = null;
  /** Agent capabilities from the initialize result; {} when the agent sent none. */
  protected agentCapabilities: Record<string, unknown> = {};
  /** Auth methods advertised at initialize; terminal args/env are never copied. */
  protected authMethods: HarnessAuthMethod[] = [];
  /** Slash commands the agent advertised for this session. */
  protected availableCommands: HarnessAvailableCommand[] = [];
  /** Whether the agent advertised the spec's `auth.logout` capability. */
  protected logoutSupported = false;
  /** Client-side terminal bridge; null when this connection has no sandbox root. */
  protected terminal: TerminalBridge | null = null;
  /** MCP facade bridge; null when no authenticated context supplier was configured. */
  protected mcp: McpOverAcpBridge | null = null;

  /** @param options - spawn argv + cwd; the handshake is lazy (typed probe failure). */
  protected constructor(options: GenericAcpOptions,) {
    this.opts = options;
  }

  protected abstract noteUsage(note: AcpUsageNote,): void;
  protected abstract toCoreModelId(wireModelId: string,): string;
  protected abstract toWireModelId(modelId: string,): string;
  protected abstract advertisedModelIds(session: { sessionId: string; options: unknown },): string[];
  protected abstract applySessionModel(sessionId: string, wireModelId: string,): Promise<void>;
  protected abstract fetchQuotaReports(): Promise<HarnessUsageReport[] | null>;
  protected abstract ensureSession(): Promise<{ sessionId: string; options: unknown }>;
  protected abstract ensureTransport(): Promise<void>;
  protected abstract handleServerRequest(method: string, params: unknown,): Promise<unknown>;
}
