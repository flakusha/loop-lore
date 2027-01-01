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
import { createProjectTools, PROJECT_WORKTREES, PROJECTS_LIST, } from "./project-tools";
import { entryVisibleToRole, } from "./tool-registry";
import { TOOL_REGISTRY, } from "./tool-registry-data";
import { createSandboxRunTool, createWebSearchTool, type McpToolCaller, SANDBOX_RUN, WEB_SEARCH, } from "./web-tools";

/** Role-based access for the opt-in worktree tools. */
export interface WorktreeToolAccess {
  /**
   * Caller's chat participant role. Unknown or missing ranks as guest, so
   * write-capable tools stay hidden (fail closed).
   */
  readonly role?: string | null;
}

/**
 * Build the opt-in tool definitions rooted at one resolved worktree.
 * @param root - server-resolved worktree root, passed as every tool's cwd
 * @param deps - optional spawn/caller seams (production uses the defaults)
 * @param access - caller role; each tool's visibility comes from its OWN
 *   registry declaration (`minRole` plus the write requirement), so no
 *   blanket allowWrite can leak a write tool past the role gate
 * @returns the visible tool definitions in spawn order
 */
export function toolsForWorktree(
  root: string,
  deps: { spawn?: ExternalSpawn; caller?: McpToolCaller; server?: McpServerEntry } = {},
  access: WorktreeToolAccess = {},
): readonly ToolDefinition[] {
  const visible = new Set(
    TOOL_REGISTRY.filter((entry,) => entryVisibleToRole(entry, access.role,)).map((entry,) => entry.name),
  );

  const projectTools = createProjectTools(root,);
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
    [PROJECTS_LIST, projectTools[0]!,],
    [PROJECT_WORKTREES, projectTools[1]!,],
  ];

  return built.filter(([name,],) => visible.has(name,)).map(([, tool,],) => tool);
}
