// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared types for the P2.1-P2.3 subprocess sandbox runner.
 */

import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "./types";
import type { ToolOwner, } from "./worker-host";

/** Where community tool isolation runs. Default "worker" preserves existing behavior. */
export type CommunitySandboxMode = "worker" | "subprocess";

/** Bounded P2.3 resource quotas for sandboxed subprocess calls. */
export interface SandboxQuotas {
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  readonly maxRpcCalls: number;
  readonly maxRpcLineBytes: number;
  readonly maxConcurrentCalls: number;
  readonly maxTimeoutMs: number;
}

/** JSON-safe subprocess request. `kind` leaves room for route/onLoad later. */
export interface SandboxToolRequest {
  v: 1;
  kind: "tool";
  toolName: string;
  directory: string;
  params: Record<string, unknown>;
  context: { actorId: string; chatId: string; };
  declaredToolIds: readonly string[];
}

/** JSON-safe subprocess response. */
export type SandboxToolResponse =
  | { v: 1; ok: true; result: ToolResult; }
  | { v: 1; ok: false; error: string; };

/** Inputs for {@link runSandboxedTool}. Same shape as worker-host for drop-in use. */
export interface RunSandboxedToolOptions {
  readonly tool: ToolDefinition;
  readonly owner: ToolOwner;
  readonly params: Record<string, unknown>;
  readonly ctx?: ToolExecutionContext;
  readonly timeoutMs: number;
  /** Optional per-call quota overrides; unset fields use process-wide defaults. */
  readonly quotas?: Partial<SandboxQuotas>;
  /** Optional override for the declared sandbox tool ids. */
  readonly declaredToolIds?: readonly string[];
}
