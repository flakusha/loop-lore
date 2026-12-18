// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * worktree-tools.ts — opt-in tool definitions rooted at one resolved
 * worktree. Split out of tool-registry.ts (size gate); the registry
 * re-exports toolsForWorktree so existing imports keep working.
 */
import { createDiscoverSkillsTool, createSkillsTool, DISCOVER_SKILLS, SKILLS, } from "../agents/skills/tool";
import type { McpServerEntry, } from "../config/schema";
import { HARNESS_JOB_UPDATE, harnessJobUpdateTool, } from "../integrations/harness/job-tools";
import type { ToolDefinition, } from "../plugins/types";
import { ASK_USER, askUserTool, } from "./ask-user-tool";
import {
  AST_GREP_REWRITE,
  AST_GREP_SEARCH,
  createAstGrepRewriteTool,
  createAstGrepSearchTool,
} from "./ast-grep-tools";
import { createCtxCallTool, createRtkRunTool, CTX_CALL, type ExternalSpawn, RTK_RUN, } from "./external-tools";
import { MEMORY_RECALL, MEMORY_REMEMBER, memoryRecallTool, memoryRememberTool, } from "./memory-tools";
import { filterRegistry, type RegistryFilter, } from "./tool-registry";
import { createSandboxRunTool, createWebSearchTool, type McpToolCaller, SANDBOX_RUN, WEB_SEARCH, } from "./web-tools";

/**
 * Build the opt-in tool definitions rooted at one resolved worktree.
 * @param root - server-resolved worktree root, passed as every tool's cwd
 * @param deps - optional spawn/caller seams (production uses the defaults)
 * @param filter - role/write visibility (defaults to read-only: a write tool
 *   such as ctx_call/sandbox_run needs an explicit grant, exactly like
 *   `filterRegistry`)
 * @returns the visible tool definitions in spawn order
 */
export function toolsForWorktree(
  root: string,
  deps: { spawn?: ExternalSpawn; caller?: McpToolCaller; server?: McpServerEntry } = {},
  filter: RegistryFilter = {},
): readonly ToolDefinition[] {
  const visible = new Set(filterRegistry(filter,).map((entry,) => entry.name),);
  const built: readonly (readonly [string, ToolDefinition,])[] = [
    [RTK_RUN, createRtkRunTool({ cwd: root, spawn: deps.spawn, },),],
    [CTX_CALL, createCtxCallTool({ cwd: root, spawn: deps.spawn, },),],
    [WEB_SEARCH, createWebSearchTool({ cwd: root, caller: deps.caller, server: deps.server, },),],
    [SANDBOX_RUN, createSandboxRunTool({ cwd: root, spawn: deps.spawn, },),],
    [AST_GREP_SEARCH, createAstGrepSearchTool({ cwd: root, spawn: deps.spawn, },),],
    [AST_GREP_REWRITE, createAstGrepRewriteTool({ cwd: root, spawn: deps.spawn, },),],
    [SKILLS, createSkillsTool({ root, },),],
    [DISCOVER_SKILLS, createDiscoverSkillsTool({ root, },),],
    [MEMORY_RECALL, memoryRecallTool,],
    [MEMORY_REMEMBER, memoryRememberTool,],
    [HARNESS_JOB_UPDATE, harnessJobUpdateTool,],
    [ASK_USER, askUserTool,],
  ];

  return built.filter(([name,],) => visible.has(name,)).map(([, tool,],) => tool);
}
