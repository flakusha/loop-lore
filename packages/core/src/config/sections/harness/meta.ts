// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness/meta.ts — external-harness JSON-schema metadata

import { HARNESS_AUTH_MODES, HARNESS_FLAVORS, HARNESS_TRANSPORTS, } from "../../schema/harness";

/** JSON-schema metadata for the `harness` section. */
export const harnessMeta = {
  type: "object" as const,
  description: "External harness integration (ACP-speaking agents: omp, opencode, ...)",
  properties: {
    acp: {
      type: "object",
      description: "ACP harness profiles (per-process stdio JSON-RPC agents)",
      properties: {
        enabled: {
          type: "boolean",
          default: false,
          description:
            "Enable the ACP harness integration at boot. Changing this file setting requires a server restart; the admin harness toggle persists a live override but cannot compose a runtime that boot disabled",
        },
        profiles: {
          type: "array",
          description:
            "External harness profiles in failover preference order. File-config edits to profile fields (command, tiers, sandboxRoot, MCP servers, etc.) take effect on the next server restart",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "loop-lore-local profile id (unique)", },
              harness: {
                type: "string",
                enum: [...HARNESS_FLAVORS,],
                default: "omp",
                description: "Which shipped ACP adapter speaks this profile (default omp)",
              },
              transport: {
                type: "string",
                enum: [...HARNESS_TRANSPORTS,],
                default: "acp",
                description: "Driver transport for this profile (only ACP stdio is implemented)",
              },
              command: {
                type: "array",
                items: { type: "string", },
                description: "Spawn argv for the ACP server (stdio NDJSON)",
              },
              strategy: {
                type: "string",
                enum: ["failover",],
                description: "Multi-profile strategy (only failover implemented)",
              },
              tiers: {
                type: "object",
                description: "Tier → concrete model mapping",
                properties: {
                  good: { type: "object", description: "Strong tier (planning/design/review)", },
                  fast: { type: "object", description: "Cheap tier (mechanical work)", },
                },
              },
              limits: {
                type: "object",
                description: "loop-lore-side usage caps (optional; missing = unlimited)",
                properties: {
                  rpm: { type: "integer", description: "Max dispatches per rolling 60s", },
                  tokensPerDay: { type: "integer", description: "Max tokens per rolling 24h", },
                },
              },
              tosGrayzoneAcknowledged: {
                type: "boolean",
                default: false,
                description:
                  "Explicit acknowledgement that harness-as-provider use of this profile for RPG/other non-chat functionalities may conflict with the provider's ToS when the profile is subscription-backed. Local execution and direct API access are unaffected. Absent/false: the profile keeps flowing exactly as today (this flag records consent only; runtime gating lives in the dispatch guard)",
              },
              generationProvider: {
                type: "string",
                description:
                  "Generation provider instance name (a config.generation.providers key) this profile's turns debit in the shared token ledger. Join key for the shared token ledger debit only. Absent = no shared-ledger debit",
              },
              authMode: {
                type: "string",
                enum: [...HARNESS_AUTH_MODES,],
                description:
                  "Proven auth mode for ToS restriction resolution: api-key/byok prove unrestricted API entitlement for non-programming surfaces; subscription modes stay coding-plan-restricted. Absent = unproven (subscription-capable flavors fail closed to restricted)",
              },
              health: {
                type: "object",
                description: "Circuit-breaker thresholds (optional)",
                properties: {
                  maxConsecutiveFailures: { type: "integer", description: "Failures before the breaker opens", },
                  cooldownMs: { type: "integer", description: "Open-breaker cooldown in ms", },
                },
              },
              sandboxRoot: {
                type: "string",
                description:
                  "Mandatory existing directory for fs-capable profiles: permission scope, child cwd and fs-bridge root. No process.cwd() fallback",
              },
              fs: {
                type: "boolean",
                default: true,
                description:
                  "Whether the profile uses the fs bridges (default true). Set false for a profile that needs no filesystem: no sandboxRoot is required and no fs capability is advertised",
              },
              bwrapPath: {
                type: "string",
                description:
                  "Absolute path to an executable bubblewrap binary used by loop-lore's wrapper to confine this profile's child. Optional; when configured but unavailable the spawn fails closed",
              },
              protocolVersion: {
                type: "number",
                description:
                  "ACP protocol version to request at initialize (default 1; 2 negotiates v2 when the agent supports it)",
              },
              mcpServers: {
                type: "array",
                description:
                  "MCP servers handed to the harness agent via session/new (stdio name/command/args/env, verbatim)",
                items: { type: "object", },
              },
              additionalDirectories: {
                type: "array",
                items: { type: "string", },
                description:
                  "Extra absolute workspace roots handed to the agent via session/new (relative entries are rejected)",
              },
              mode: {
                type: "string",
                description:
                  "Default mode id for session/set_mode (e.g. plan/act); absent = only explicitly passed ids are sent",
              },
            },
          },
        },
      },
    },
    repoAccess: {
      type: "object",
      description:
        "RSI repo-root access tier (DANGEROUS, default off): lets the server-resolved internal-service principal execute repo commands and touch repo-root paths (src/, .plan/, migrations, workflows). Every decision is audited to tool_call_audit; the gate fails closed",
      properties: {
        enabled: {
          type: "boolean",
          default: false,
          description:
            "Master switch for the repo-access tier. False (default) denies every repo-access execution regardless of principal or grants; only the operator may enable it",
        },
      },
    },
    transcripts: {
      type: "object",
      description:
        "External harness transcript/log/session import (default off, admin-gated, read-only preview/import).",
      properties: {
        enabled: { type: "boolean", default: false, description: "Master switch (default off).", },
        maxBytes: { type: "integer", default: 1048576, description: "Per-file max bytes (hard ceiling 16 MiB).", },
        maxTurns: { type: "integer", default: 200, description: "Max normalized turns kept per session.", },
        redaction: {
          type: "object",
          description: "Strict redaction policy.",
          properties: {
            mode: { type: "string", enum: ["strict",], default: "strict", },
            redactSecrets: { type: "boolean", default: true, },
            redactAbsoluteHomePaths: { type: "boolean", default: true, },
          },
        },
        sources: {
          type: "array",
          description: "Allowlisted external transcript sources with absolute roots.",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", description: "Source kind allowlist.", },
              enabled: { type: "boolean", default: false, },
              roots: { type: "array", items: { type: "string", }, description: "Absolute, realpath-confined roots.", },
            },
          },
        },
      },
    },
    queue: {
      type: "object",
      description:
        "Local harness turn queue admission and bounded rate-limit retry. Defaults preserve queue concurrency (2) and only change behavior for classified rate-limit failures.",
      properties: {
        maxConcurrent: {
          type: "integer",
          default: 2,
          description: "Max running harness turns this process may claim globally (per-profile remains serialized).",
        },
        rateLimit: {
          type: "object",
          description:
            "Bounded adaptive retry for rate-limit-classified failures only (priority>0 urgent, ==0 normal, <0 background).",
          properties: {
            urgent: { type: "object", description: "Retry budget for priority>0 turns.", },
            normal: { type: "object", description: "Retry budget for priority==0 turns.", },
            background: { type: "object", description: "Retry budget for priority<0 turns.", },
          },
        },
      },
    },
  },
  required: ["acp",] as const,
};
