// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/harness.ts — external-harness config types
//
// `harness.acp` enumerates external ACP-speaking harness profiles (omp,
// opencode, ...) loop-lore may drive. Tiers ("good"/"fast") are loop-lore-side
// labels — no harness advertises roles over ACP — so each tier maps to a
// concrete `provider/id` model id that the profile must advertise.

/** The two harness tiers, as a runtime list (wire/validation cannot drift). */
export const HARNESS_TIERS = ["good", "fast",] as const;

/** A harness tier: `good` → planning/design/review, `fast` → mechanical. */
export type HarnessTierId = (typeof HARNESS_TIERS)[number];

/** Capabilities a harness tier is trusted to provide. */
export const HARNESS_CAPABILITIES = ["tools", "thinking",] as const;

/** Capability flag name. */
export type HarnessCapability = (typeof HARNESS_CAPABILITIES)[number];

// Operator request (2026-12-07): gemini-cli, cline, cursor, goose and kiro are now explicitly requested; the formerly closed seven-flavor set is extended below.
/** ACP harness flavors loop-lore ships adapters for (runtime list: wire/validation cannot drift). */
export const HARNESS_FLAVORS = [
  "omp",
  "opencode",
  "codex",
  "claude-code",
  "hermes",
  "openclaw",
  "antigravity",
  "gemini-cli",
  "cline",
  "cursor",
  "goose",
  "kiro",
] as const;

/** Which shipped adapter speaks a profile's wire. */
export type HarnessFlavor = (typeof HARNESS_FLAVORS)[number];

/** Transports a profile may use (runtime list: wire/validation cannot drift). */
export const HARNESS_TRANSPORTS = ["acp",] as const;

/** Which driver speaks a profile transport. */
export type HarnessTransport = (typeof HARNESS_TRANSPORTS)[number];

/** Auth modes a harness profile may prove its entitlement with (mirrors `TosAuthMode` in src/integrations/harness/provider-tos.ts; runtime list: validation cannot drift). */
export const HARNESS_AUTH_MODES = ["api-key", "byok", "local", "subscription", "subscription-signin",] as const;

/** How a harness profile proves its entitlement (see `HARNESS_AUTH_MODES`). */
export type HarnessAuthMode = (typeof HARNESS_AUTH_MODES)[number];

/** Refusal when an fs-capable profile has no sandbox root to confine its bridges to. */
export class HarnessFsRootRequiredError extends Error {
  /** @param profile - the profile name (never its spawn argv or credentials) */
  constructor(profile: string,) {
    super(
      `harness.acp.profiles["${profile}"]: sandboxRoot is required for an fs-capable profile; ` +
        "set it to an existing directory (or set fs:false if this profile needs no filesystem)",
    );

    this.name = "HarnessFsRootRequiredError";
  }
}

/** One tier: the concrete model id plus what it is trusted to do. */
export interface AcpTierConfig {
  /**
   * Concrete `provider/id` model id, exactly as the harness advertises it via
   * ACP `session/new` configOptions. Role aliases (`@smol`) are invalid —
   * harnesses never advertise roles over the wire.
   */
  model: string;
  /** Capability flags this tier satisfies. */
  capabilities: HarnessCapability[];
}

/** Optional loop-lore-side usage caps for one profile. Missing = unlimited. */
export interface AcpProfileLimits {
  /** Max prompt dispatches per rolling 60s window. */
  rpm?: number;
  /** Max tokens (in + out) per rolling 24h window. */
  tokensPerDay?: number;
}

/** Optional circuit-breaker thresholds for one profile. */
export interface AcpProfileHealth {
  /** Consecutive failures before the profile's breaker opens (default 3). */
  maxConsecutiveFailures?: number;
  /** How long an open breaker blocks the profile (default 300000 ms). */
  cooldownMs?: number;
}

/**
 * One MCP server handed to the harness agent via ACP `session/new` (stdio
 * only — the passthrough is verbatim, so an http/sse entry has no wire
 * mapping yet; add one when a profile needs it).
 *
 * This is the per-profile ACP passthrough, not the top-level
 * `[mcp.servers.*]` section (`./mcp.ts`): entries here are sent verbatim to
 * the agent; that section is loop-lore's own client config, validated at load.
 */
export interface McpServerConfig {
  /** Server name, as the agent sees it. */
  name: string;
  /** Spawn argv head for a stdio server. */
  command: string;
  /** Spawn argv tail. */
  args?: string[];
  /** Environment entries for the spawned server. */
  env?: Array<{ name: string; value: string }>;
}

/** One external harness profile: how to spawn it and what it offers. */
export interface AcpProfileConfig {
  /** loop-lore-local identifier; unique across the profiles list. */
  name: string;
  /**
   * Spawn argv for the ACP server (stdio, newline-delimited JSON-RPC).
   * Credentials/profile selection ride here — loop-lore never reads them.
   */
  command: string[];
  /** Tier → concrete model mapping; at least one tier required. */
  tiers: Partial<Record<HarnessTierId, AcpTierConfig>>;
  /** Selection strategy: only `failover` is implemented. */
  strategy?: "failover";
  /** Which shipped adapter speaks this profile's wire. Default: `"omp"`. */
  harness?: HarnessFlavor;
  /**
   * Transport used to drive this profile. Only ACP stdio has a driver; sdk
   * is rejected at config validation until a second driver exists.
   */
  transport?: HarnessTransport;
  /** Optional usage caps (rpm / tokensPerDay). */
  limits?: AcpProfileLimits;
  /** Optional breaker thresholds. */
  health?: AcpProfileHealth;
  /**
   * Whether this profile gets the fs read/write bridges. Defaults to true,
   * matching the shipped adapters; set false for a profile that needs no
   * filesystem — such a profile needs no sandboxRoot and advertises no fs.
   */
  fs?: boolean;
  /**
   * Mandatory for an fs-capable profile: an existing directory used as the
   * permission scope, child cwd and fs-bridge root. There is NO process.cwd()
   * fallback. Traversal and non-directories are rejected at config load.
   */
  sandboxRoot?: string;
  /**
   * Opt-in OS confinement: absolute path to an executable bubblewrap binary.
   * When set, the harness child is spawned under loop-lore's bwrap wrapper;
   * a configured-but-unavailable binary refuses the spawn (fail closed).
   */
  bwrapPath?: string;
  /** ACP protocol version to request at initialize (default 1; 2 for v2-capable agents). */
  protocolVersion?: number;
  /**
   * MCP servers the agent connects to (ACP `session/new` `mcpServers`,
   * verbatim). Absent/empty = the agent gets none.
   */
  mcpServers?: McpServerConfig[];
  /**
   * Extra workspace roots handed to the agent (ACP `session/new`
   * `additionalDirectories`). Every entry must be absolute — a relative
   * entry is rejected locally before the request goes out.
   */
  additionalDirectories?: string[];
  /**
   * Default mode id for ACP `session/set_mode` (e.g. omp plan/act). Absent
   * = the adapter sends only an explicitly passed id.
   */
  mode?: string;
  /**
   * Explicit user acknowledgement that driving this profile for RPG/other
   * non-chat functionalities may conflict with the provider's ToS when the
   * profile is subscription-backed. Absent/false by default; records consent
   * and gates subscription-backed flavors at dispatch via the profile selector.
   */
  tosGrayzoneAcknowledged?: boolean;
  /**
   * Generation provider instance name (a `config.generation.providers` key)
   * this profile's turns debit in the shared token ledger. Join key for the
   * shared token ledger debit only. Absent = no shared-ledger debit.
   */
  generationProvider?: string;
  /**
   * Proven auth mode for ToS restriction resolution (`providerTosRestriction`
   * in src/integrations/harness/provider-tos.ts). `api-key`/`byok` prove an
   * unrestricted API entitlement for non-programming surfaces; absent =
   * unproven, subscription-capable flavors fail closed to restricted.
   */
  authMode?: HarnessAuthMode;
}

/** `harness.acp` sub-config. */
export interface HarnessAcpConfig {
  /** Master switch; disabled profiles are never probed or selected. */
  enabled: boolean;
  /** Configured profiles, in failover preference order. */
  profiles: AcpProfileConfig[];
}

/**
 * `harness.repoAccess` sub-config: the RSI repo-root access tier
 * (epic-harness-rsi-repo-access).
 *
 * SECURITY BOUNDARY — DANGEROUS CAPABILITY. Enabling this tier lets the
 * server-resolved `internal-service` principal execute repo commands and
 * touch repo-root paths (`src/`, `.plan/`, migrations, workflows) that every
 * other principal is confined away from. It is disabled by default, never
 * auto-enabled, and only the operator turns it on (file config or the admin
 * harness-settings override). Every execution decision is audited to
 * `tool_call_audit`; the gate fails closed on every absent/unknown input.
 */
export interface RepoAccessConfig {
  /**
   * Master switch for the repo-access tier. `false` (the default) denies
   * every repo-access execution regardless of principal or grants.
   */
  enabled: boolean;
}
/** External transcript source kinds (runtime list: validation cannot drift). */
export const HARNESS_TRANSCRIPT_SOURCE_KINDS = [
  "omp",
  "opencode",
  "agy",
  "aider",
  "cline",
  "openclaw",
  "claude_code",
  "codex",
  "gemini_cli",
  "goose",
  "cursor",
  "kiro",
  "hermes",
  "amp",
  "generic_jsonl",
  "generic_text",
] as const;

/** One supported external transcript source kind. */
export type HarnessTranscriptSourceKind = (typeof HARNESS_TRANSCRIPT_SOURCE_KINDS)[number];

/** Redaction policy for imported external transcripts. Strict only. */
export interface HarnessTranscriptRedactionConfig {
  /** Redaction mode; only "strict" is accepted. */
  mode: "strict";
  /** Redact token/key/auth/env-like secret values. */
  redactSecrets: boolean;
  /** Redact absolute home-directory paths. */
  redactAbsoluteHomePaths: boolean;
}

/** One configured external transcript source root set. */
export interface HarnessTranscriptSourceConfig {
  /** Source kind (allowlist). */
  kind: HarnessTranscriptSourceKind;
  /** Master per-source enable flag (default false). */
  enabled: boolean;
  /** Absolute, realpath-confined roots allowed for this source. */
  roots: string[];
}

/** `harness.transcripts` sub-config: external transcript import (default off). */
export interface HarnessTranscriptsConfig {
  /** Master switch; false means no reads/imports. */
  enabled: boolean;
  /** Per-file max bytes (hard ceiling 16 MiB). */
  maxBytes: number;
  /** Max normalized turns kept. */
  maxTurns: number;
  /** Redaction policy (strict only). */
  redaction: HarnessTranscriptRedactionConfig;
  /** Explicit source allowlist; unknown kinds rejected. */
  sources: HarnessTranscriptSourceConfig[];
}

/** Bounded retry budget for one queue urgency class. */
export interface HarnessQueueRateLimitPolicy {
  enabled: boolean;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
  respectResetAt: boolean;
  maxTotalWaitMs: number;
}

/** Local harness turn queue admission and retry settings. */
export interface HarnessQueueConfig {
  maxConcurrent: number;
  rateLimit: {
    urgent: HarnessQueueRateLimitPolicy;
    normal: HarnessQueueRateLimitPolicy;
    background: HarnessQueueRateLimitPolicy;
  };
}

/** Top-level `harness` section. */
export interface HarnessConfig {
  acp: HarnessAcpConfig;
  /**
   * RSI repo-root access tier. Optional: an absent section means disabled
   * (resolve through the default at the gate — `loadConfig` omits
   * unconfigured sections, so absence must never widen access).
   */
  repoAccess?: RepoAccessConfig;
  /**
   * External transcript/log/session import. Optional: absence means disabled.
   */
  transcripts?: HarnessTranscriptsConfig;
  /** Local turn queue admission/retry settings. */
  queue?: HarnessQueueConfig;
}
