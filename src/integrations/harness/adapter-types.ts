// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness-agnostic ACP adapter contract.
 *
 * Everything outside `omp.ts` (registry, selector, ledger, breaker,
 * telemetry) consumes THIS interface; omp-specific wire details stay inside
 * the omp reference implementation. A future opencode/codex/claude-code
 * adapter implements the same verbs over its own harness flavor.
 *
 * Wire facts (verified against the vendored ACP protocol,
 * oh-my-pi packages/utils/src/acp/connection.ts:223-287): JSON-RPC 2.0 over
 * stdio, newline-delimited; client methods `initialize`, `session/new`,
 * `session/set_config_option`, `session/prompt`; client notification
 * `session/cancel`; server-originated requests `session/request_permission`,
 * `fs/read_text_file`; notifications `session/update`, `_omp/usage`-style
 * reports.
 */

import type { WireEffortLevel, } from "../../aux-pipeline/effort-levels";
import type { HarnessFlavor, McpServerConfig, } from "../../config/schema/harness";
import { type HarnessAvailableCommand, } from "./acp-session-update";
import type { McpOverAcpOptions, } from "./mcp-over-acp";
import type { TerminalBridgeOptions, } from "./terminal-bridge";
import { type HarnessTurnTranscript, } from "./turn-transcript";

/** Quota report status, as published by harness `_omp/usage`-style reports. */
export type HarnessUsageStatus = "ok" | "warning" | "exhausted" | "unknown";

/**
 * Which provider-quota wire surface an adapter publishes, as a closed union.
 *
 * Wire survey (2026-11-11): ACP v1 has NO requestable quota method — its only
 * usage element is the `usage_update` session-update notification, which
 * reports context-window fill (`used`/`size`) plus optional session cost, i.e.
 * not provider quota. The one real surface is omp's private `_omp/usage` ext
 * method; every other flavor declares "none". The usage-ledger's config
 * limits still bound every profile either way.
 */
export const HARNESS_QUOTA_SURFACES = ["omp-ext", "none",] as const;
/** A `HARNESS_QUOTA_SURFACES` member. */
export type HarnessQuotaSurface = (typeof HARNESS_QUOTA_SURFACES)[number];

/** One provider quota report, normalized across harnesses. */
export interface HarnessUsageReport {
  /** Provider id inside the harness (e.g. `zai`). */
  providerId: string;
  status: HarnessUsageStatus;
  /** Remaining fraction 0..1, or null when the harness does not say. */
  remainingFraction: number | null;
  /** ISO timestamp when the quota window resets, or null. */
  resetsAt: string | null;
}

/**
 * Token usage of one finished turn. Null when the harness reported no token
 * counts - the counts never come from the `usage_update` event, whose `used`
 * and `size` are CONTEXT-WINDOW metrics, not this turn's input/output tokens.
 */
export interface HarnessTurnUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** Result of one harness turn. */
export interface HarnessTurnResult {
  /** Collected response text (agent message chunks concatenated). */
  text: string;
  /** Harness stop reason (`end_turn`, `max_tokens`, ...). */
  stopReason: string;
  usage: HarnessTurnUsage | null;
  /**
   * Cost the harness reported, in USD; null when it reported none. The cost
   * rides the `usage_update` event (the stable ACP v1 `PromptResponse` has no
   * `usage` property at all), and the protocol reports it as the SESSION's
   * cumulative cost - a multi-turn session stores the running total per turn.
   */
  costUsd: number | null;
  /**
   * Context-window tokens in use at the last `usage_update`, or null when
   * the harness reported none. Distinct from `usage` (this turn's tokens):
   * this is the session's context fill, never a quota figure.
   */
  contextUsed?: number | null;
  /** Context-window size from the last `usage_update`, or null when unreported. */
  contextSize?: number | null;
  /** ACP session id the turn ran in, when the harness reported one. */
  acpSessionId: string | null;
  /** Everything the turn streamed: text, reasoning, tool calls, tool results. */
  transcript: HarnessTurnTranscript;
}

/** Typed failure kinds a harness adapter reports. `@throws` never — errors are values. */
export type HarnessAcpErrorKind =
  | "spawn"
  | "initialize"
  | "session"
  | "auth_required"
  | "auth"
  | "model"
  | "prompt";

/** Error raised (via promise rejection) by an adapter call. */
export class HarnessAcpError extends Error {
  /** Machine-readable failure class the selector's breaker keys off. */
  readonly kind: HarnessAcpErrorKind;
  /** Counts only — never tool arguments, wire data or credentials. */
  readonly sideEffects?: { toolCalls: number; toolResults: number };

  /**
   * @param kind - failure class
   * @param message - human-readable detail
   * @param options - cause chain and optional side-effect counts
   */
  // eslint-disable-next-line local/options-object-params -- public error constructor mirrors Error(kind, message, options)
  constructor(
    kind: HarnessAcpErrorKind,
    message: string,
    options?: { cause?: unknown; sideEffects?: { toolCalls: number; toolResults: number } },
  ) {
    super(message, { cause: options?.cause, },);
    this.name = "HarnessAcpError";
    this.kind = kind;
    this.sideEffects = options?.sideEffects;
  }
}

/**
 * Typed auth failure: the harness asked for login the client does not perform.
 * Message and fields carry only profile, flavor and a fixed reason.
 */
export class HarnessAuthRequiredError extends HarnessAcpError {
  /** Profile whose harness refused the turn. */
  readonly profile: string;
  /** Configured flavor of that profile. */
  readonly flavor: HarnessFlavor;
  /** Fixed, credential-free action for the caller. */
  readonly reason: string;

  /**
   * @param input - affected profile, its flavor, and the fixed reason
   */
  constructor(input: { profile: string; flavor: HarnessFlavor; reason: string },) {
    super("auth_required", `auth_required: profile "${input.profile}" (${input.flavor}) — ${input.reason}`,);
    this.name = "HarnessAuthRequiredError";
    this.profile = input.profile;
    this.flavor = input.flavor;
    this.reason = input.reason;
  }
}

/**
 * Raised when a permission decision targets an ask the harness NO LONGER
 * HOLDS — the turn was cancelled or the ask was withdrawn. Distinct from a
 * transport failure: the ask is gone, so no retry can ever deliver it.
 */
export class PermissionAskGoneError extends HarnessAcpError {
  /**
   * @param message - human-readable detail
   */
  constructor(message = "no pending permission request",) {
    super("session", message,);
    this.name = "PermissionAskGoneError";
  }
}

/**
 * The spec's answer to a permission request (vendored ACP v1 schema,
 * `RequestPermissionOutcome`) — the ONLY two shapes the protocol allows. The
 * mapping from a decision onto this shape lives in permission-outcome.ts.
 */
export type WirePermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

/**
 * Raised when the harness REFUSES a decision it cannot express: the wire
 * answer carries a rejection, so the decision did not take effect. The ask is
 * answered either way - nothing is left to decide.
 */
export class PermissionDecisionRefusedError extends PermissionAskGoneError {
  /** The answer that went on the wire: it refused the tool call. */
  readonly answer: WirePermissionOutcome;

  /**
   * @param answer - the wire answer that carried the refusal
   * @param message - human-readable detail
   */
  constructor(
    answer: WirePermissionOutcome,
    message = "the harness refused the decision - the tool call was refused",
  ) {
    super(message,);
    this.name = "PermissionDecisionRefusedError";
    this.answer = answer;
  }
}

/** Stable, bounded content blocks accepted by ACP `session/prompt`. */
export interface HarnessTextContent {
  type: "text";
  text: string;
}
export interface HarnessImageContent {
  type: "image";
  data: string;
  mimeType: string;
  uri?: string;
}
export interface HarnessResourceContent {
  type: "resource";
  resource: { uri: string; text?: string; blob?: string; mimeType?: string };
}
export interface HarnessResourceLinkContent {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
  title?: string;
  description?: string;
  size?: number;
}
export type HarnessPromptContent =
  | HarnessTextContent
  | HarnessImageContent
  | HarnessResourceContent
  | HarnessResourceLinkContent;
/** A plain string prompt keeps working; blocks carry images and resources. */
export type HarnessPromptInput = string | HarnessPromptContent[];

/**
 * One auth method from the `initialize` result. Terminal `args`/`env` are
 * deliberately not copied — they may carry secrets and are never echoed.
 */
export interface HarnessAuthMethod {
  id: string;
  name: string;
  description: string | null;
  type: "agent" | "terminal";
}

/** Read-only session facts: the adapter's status/session-info surface. */
export interface HarnessAcpSessionInfo {
  protocolVersion: number | null;
  modeId: string | null;
  authMethods: HarnessAuthMethod[];
  availableCommands: HarnessAvailableCommand[];
  logoutSupported: boolean;
}

/**
 * One live connection to a harness profile. All methods may reject with
 * {@link HarnessAcpError}; the caller records the failure with its breaker.
 */
export interface HarnessAcpAdapter {
  /** Model ids the harness currently advertises (`provider/id` strings). */
  enumerateModels(): Promise<string[]>;
  /**
   * Switch the session's model to a concrete advertised id.
   * @param modelId - concrete `provider/id` model id
   * @throws {HarnessAcpError} kind `model` when the harness rejects the id
   */
  setModel(modelId: string,): Promise<void>;
  /**
   * Run one prompt turn and collect the response.
   * @param prompt - prompt text or bounded structured content blocks
   * @throws {HarnessAcpError} kind `prompt` on failure
   */
  prompt(prompt: string,): Promise<HarnessTurnResult>;
  /** Structured variant for callers with image/resource blocks; optional for string-only adapters. */
  promptContent?(prompt: HarnessPromptContent[],): Promise<HarnessTurnResult>;
  /**
   * Request a reasoning-effort level for this session. Optional: an adapter
   * whose harness advertises no effort config option never touches the wire,
   * so the turn runs at the harness's own default.
   * @param level - requested level, in {@link HarnessEffortLevel}
   * @throws {HarnessAcpError} kind `session` when the harness rejects the option
   */
  setEffort?(level: HarnessEffortLevel,): Promise<void>;
  /**
   * Cancel the in-flight prompt turn via the `session/cancel` notification.
   * @throws {HarnessAcpError} kind `session` when no live session exists
   */
  cancel(): Promise<void>;
  /**
   * Quota reports, when the harness publishes them.
   * @returns reports, or null when the harness has no quota surface.
   */
  fetchUsageReports(): Promise<HarnessUsageReport[] | null>;
  /**
   * The provider-quota wire surface this adapter publishes. A static wire
   * fact, readable without spawning: the usage ledger and the admin usage
   * surface render it verbatim, with "none" meaning the config limits are
   * the only quota bound on the profile.
   */
  readonly quotaSurface: HarnessQuotaSurface;
  /** Read-only handshake/session facts; never transport or credential values. */
  sessionInfo?(): HarnessAcpSessionInfo;
  /** The open server-originated permission request, when one awaits an outcome. */
  pendingPermission(): PendingPermission | null;
  /**
   * Answer the open permission request.
   * @param outcome - the client's choice among the harness's options
   * @returns the answer that went on the wire
   * @throws {PermissionAskGoneError} when the harness no longer holds the ask
   * @throws {PermissionDecisionRefusedError} when the harness could not
   *   express the decision and refused the tool call instead
   */
  respondPermission(outcome: PermissionOutcome,): WirePermissionOutcome;
  /**
   * Switch the session's mode (plan/act) via `session/set_mode`.
   * @param modeId - the mode id, or omitted for the profile-configured default
   * @returns the harness's reply (its confirmed mode when it echoes one)
   * @throws {HarnessAcpError} kind `session` when no mode id is known or the harness rejects it
   */
  setMode(modeId?: string,): Promise<unknown>;
  /**
   * Sessions the harness remembers, via `session/list`.
   * @returns session ids with their cwd, when the harness reports one.
   * @throws {HarnessAcpError} kind `session` on failure
   */
  listSessions(): Promise<Array<{ sessionId: string; cwd: string | null }>>;
  /**
   * Re-attach to a remembered session via `session/resume`, without replay:
   * the transcript restarts empty and the next prompt continues the session.
   * @param sessionId - the remembered session id
   * @throws {HarnessAcpError} kind `session` on failure
   */
  resumeSession(sessionId: string,): Promise<void>;
  /**
   * Re-attach to a remembered session via `session/load`, replaying its
   * history: the harness re-emits `session/update` notifications, which the
   * engine folds into a fresh transcript.
   * @param sessionId - the remembered session id
   * @returns the replayed transcript
   * @throws {HarnessAcpError} kind `session` on failure
   */
  loadSession(sessionId: string,): Promise<HarnessTurnTranscript>;
  /** Terminate the underlying process/connection. Idempotent. */
  close(): void;
}

/**
 * The client's DECISION about a server-originated `session/request_permission`
 * — the internal vocabulary, not the wire shape. The wire answer is the
 * spec's `RequestPermissionOutcome` (see {@link WirePermissionOutcome}).
 */
export interface PermissionOutcome {
  /** The decision's verb — the spec's `PermissionOptionKind` vocabulary. */
  outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancelled";
  /** Chosen option id, when the harness's permission options carry ids. */
  optionId?: string;
}

/** A server-originated permission request awaiting the client's outcome. */
export interface PendingPermission {
  /** Raw `session/request_permission` params (options, tool call, ...). */
  params: unknown;
  /** The tool-call kind the harness asked about, when given. */
  kind: string | null;
}

/**
 * The per-thread spawn scope a thread-scoped connection runs under: the
 * thread id (the subject its work is attributed to), the thread dir (the
 * child's cwd and the FS bridge root) and the mount paths the child may
 * read. It carries NO secret value — only the path of a 0600 artifact.
 */
export interface ThreadSpawnScope {
  /** The thread id — the subject the thread's work is attributed to. */
  readonly threadId: string;
  /** The user the thread belongs to: the only principal that may decide its asks. */
  readonly userId: string;
  /** The thread dir: the child's cwd and the FS bridge root. */
  readonly root: string;
  /** Extra child env: mount PATHS only, never a secret value. */
  readonly env: Record<string, string>;
}

/** Optional per-connection knobs a flavor factory may pass through. */
export interface HarnessAdapterCommandOptions {
  /** Working directory for session/new. */
  cwd?: string;
  /** Explicit server-resolved fs root — never the process cwd fallback. */
  sandboxRoot?: string;
  /** Optional bubblewrap binary path; confinement is opt-in and fails closed. */
  bwrapPath?: string;
  /**
   * The per-thread spawn scope (thread id, FS root, mount paths). Absent on
   * the shared per-profile connection.
   */
  thread?: ThreadSpawnScope;
  /** Per-request timeout in ms. */
  requestTimeoutMs?: number;
  /** ACP protocol version to request at initialize (default 1; 2 for v2-capable flavors). */
  protocolVersion?: number;
  /** Serves server-originated `fs/read_text_file` asks; without one the adapter answers them as unsupported. */
  readTextFile?: (path: string,) => Promise<string>;
  /**
   * Serves server-originated `fs/write_text_file` asks; without one the
   * adapter answers them as unsupported (and advertises no write bridge).
   */
  writeTextFile?: (path: string, content: string,) => Promise<void>;
  /**
   * Counts one client-side request the ACP child makes (fs bridge, terminal
   * methods, MCP facade) against the turn's session budget, under a stable
   * unit name per method (fs_read/fs_write, the terminal method name, and
   * mcp_list/mcp_call/mcp_ping). Returns null to allow it, or a refusal detail
   * when the budget is exhausted; the request is then refused with a
   * `budget_exceeded` JSON-RPC error and never executed.
   */
  countRequest?: (tool: string,) => string | null;
  /**
   * Opt in to the terminal-auth capability: advertises
   * `clientCapabilities.auth.terminal`. Off by default; normal auth stays
   * out-of-band (vendor CLI login), so the handshake stays byte-identical
   * for every flavor.
   */
  terminalAuth?: boolean;
  /**
   * Terminal bridge ceilings. The sandbox root is always the profile's own;
   * a relative cwd is resolved inside it and an escape is refused.
   */
  terminal?: Omit<TerminalBridgeOptions, "sandboxRoot">;
  /** MCP-over-ACP facade deps; absent means the `mcp/*` methods are unsupported. */
  mcp?: McpOverAcpOptions;
  /** MCP servers `session/new` hands to the agent (verbatim); absent = none. */
  mcpServers?: McpServerConfig[];
  /**
   * Extra workspace roots `session/new` hands to the agent. Every entry must
   * be absolute — a relative entry is rejected before the request goes out.
   */
  additionalDirectories?: string[];
  /** Default mode id `setMode()` sends when called without one. */
  mode?: string;
  /** Called once per open permission request, so hosts can prompt a human. */
  onPermissionRequest?: (pending: PendingPermission,) => void;
  /** Called when the connection dies or closes with an ask still parked, so hosts drop the queue entry. */
  onPermissionWithdrawn?: () => void;
}

/**
 * Adapter factory options for one turn: the connection's root plus the
 * per-request budget counter, when one was injected.
 * @param input - thread scope (null for shared), worktree root, counter
 * @returns the options to pass to the factory, or undefined when empty
 */
export function adapterFactoryOptions(input: {
  scope: ThreadSpawnScope | null;
  worktreeRoot: string | undefined;
  countRequest: ((tool: string,) => string | null) | undefined;
},): HarnessAdapterCommandOptions | undefined {
  const { scope, worktreeRoot, countRequest, } = input;
  const base = scope !== null
    ? { cwd: scope.root, thread: scope, }
    : worktreeRoot === undefined
    ? {}
    : { cwd: worktreeRoot, };

  const empty = scope === null && worktreeRoot === undefined;

  if (countRequest !== undefined) { return { ...base, countRequest, }; }

  return empty ? undefined : base;
}

/**
 * Stable budget unit name for one `mcp/*` request the ACP child makes, as the
 * `countRequest` contract names it. Known methods get a short stable name so
 * the session budget's per-tool limits and repeat keys never depend on wire
 * spelling; an unknown `mcp/*` method keeps its wire name (still counted,
 * never silently free).
 * @param method - the `mcp/*` wire method
 * @returns the budget unit name
 */
export function mcpBudgetTool(method: string,): string {
  switch (method) {
    case "mcp/list_tools":
      return "mcp_list";
    case "mcp/call_tool":
      return "mcp_call";
    case "mcp/ping":
      return "mcp_ping";
    default:
      return method;
  }
}

/**
 * The `models` session field as the ACP-serving harnesses return it
 * (claude-agent-acp, hermes): `availableModels: [{modelId, name, description}]`
 * plus `currentModelId`, instead of a stable ACP v1 model configOption.
 */
export interface SessionModelStateShape {
  models?: {
    availableModels?: Array<{ modelId?: unknown }> | null;
  } | null;
}

/**
 * Factory the registry uses to connect one profile. Production passes the
 * omp adapter; tests pass a fake. Must not throw — connection failures are
 * reported through the first adapter call rejecting.
 * @param profile - profile name being connected
 * @param command - spawn argv from the profile config
 * @param options - optional cwd/timeout/read-file/permission knobs
 */
export type HarnessAdapterFactory = (
  profile: string,
  command: string[],
  options?: HarnessAdapterCommandOptions,
) => PromiseLike<HarnessAcpAdapter> | HarnessAcpAdapter;

/**
 * Reasoning-effort level a harness turn may request - the generation leg's
 * wire vocabulary (`none` = no reasoning), so one caller vocabulary covers
 * both legs.
 */
export type HarnessEffortLevel = WireEffortLevel;
