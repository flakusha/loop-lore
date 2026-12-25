// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * tool-registry-data.ts — the static TOOL_REGISTRY table.
 *
 * Split out of tool-registry.ts for the file-size gate: this module is data
 * only, while the registry queries and schema lookup stay in tool-registry.ts
 * (which re-exports the table, so consumers keep importing from there).
 */
import { DISCOVER_SKILLS, SKILLS, } from "../agents/skills/tool";
import { ChatParticipantRole, } from "../db/enums-core/actors";
import { HARNESS_JOB_UPDATE, } from "../integrations/harness/job-tools";
import {
  HARNESS_RUN_LIST,
  HARNESS_RUN_LOG_TAIL,
  HARNESS_RUN_READ,
  HARNESS_RUN_TRANSCRIPT,
} from "../integrations/harness/run-history-tools";
import { ASK_USER, } from "./ask-user-tool";
import { AST_GREP_BINARY, } from "./ast-grep-executor";
import { AST_GREP_REWRITE, AST_GREP_SEARCH, } from "./ast-grep-tools";
import { CTX_CALL, RTK_RUN, VENDOR_COMMANDS, } from "./external-tools";
import { MEMORY_RECALL, MEMORY_REMEMBER, } from "./memory-tools";
import { PROJECT_WORKTREES, PROJECTS_LIST, } from "./project-tools";
import type { ToolRegistryEntry, } from "./tool-registry";
import { SANDBOX_RUN, WEB_SEARCH, } from "./web-tools";

// ponytail: static VENDOR declarations only — no discovery/install; add a real dependency-tier resolver when a third vendored tool arrives.
/** The registry — one row per registered external tool. */
export const TOOL_REGISTRY: readonly ToolRegistryEntry[] = [
  {
    name: RTK_RUN,
    domain: "source-code",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: VENDOR_COMMANDS.rtk, },
  },
  {
    name: CTX_CALL,
    domain: "source-code",
    cost: "cheap",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: VENDOR_COMMANDS.leanCtx, },
  },
  {
    name: WEB_SEARCH,
    domain: "web-search",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: SANDBOX_RUN,
    domain: "sandbox",
    cost: "cheap",
    // Fail closed: ctx_execute runs code, so it mutates sandbox state exactly
    // like ctx_call does — a scoped subagent needs an explicit write grant.
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: AST_GREP_SEARCH,
    domain: "ast-grep",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: AST_GREP_BINARY, },
  },
  {
    name: AST_GREP_REWRITE,
    domain: "ast-grep",
    cost: "cheap",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: AST_GREP_BINARY, },
  },
  {
    // Native deferred catalog: list/load/read, no external binary.
    name: SKILLS,
    domain: "skills",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    // Names-only discovery over the same loader; never a body.
    name: DISCOVER_SKILLS,
    domain: "skills",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: MEMORY_RECALL,
    domain: "memory",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: MEMORY_REMEMBER,
    domain: "memory",
    cost: "free",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: HARNESS_JOB_UPDATE,
    domain: "jobs",
    cost: "free",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: HARNESS_RUN_READ,
    domain: "jobs",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: HARNESS_RUN_LIST,
    domain: "jobs",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: HARNESS_RUN_TRANSCRIPT,
    domain: "jobs",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: HARNESS_RUN_LOG_TAIL,
    domain: "jobs",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: ASK_USER,
    domain: "interaction",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: PROJECTS_LIST,
    domain: "projects",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: PROJECT_WORKTREES,
    domain: "projects",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
];
