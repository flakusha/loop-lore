// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * project-tools.ts — read-only assistant tools over the scoped-project
 * registry (`src/projects/project-service.ts`).
 *
 * Scope: tools are factory-bound to one server-resolved worktree root (the
 * same root `toolsForWorktree` resolves through principal-scope upstream),
 * never to a caller-supplied path. `project_worktrees` additionally refuses
 * any project whose worktree list does not contain that bound root, and
 * both tools serialize only the bound worktree (siblings filtered out
 * via a single-entry absPath scope, rollup recomputed over it).
 */
import type { ToolDefinition, ToolResult, } from "../plugins/types";
import {
  filterSummaryToScope,
  ledgerOwnerLaneFor,
  listCachedProjects,
  type ProjectScope,
  syncProject,
  syncProjectById,
} from "../projects/project-service";
import { jsonStringifyOr, } from "../utils";

/** Canonical read tool name — also a TOOL_REGISTRY row. */
export const PROJECTS_LIST = "projects_list";
/** Canonical read tool name — also a TOOL_REGISTRY row. */
export const PROJECT_WORKTREES = "project_worktrees";

/** Structured refusal result — never a thrown tool error. */
function refusal(code: string, message: string,): ToolResult {
  return { content: jsonStringifyOr({ error: code, message, },), isError: true, };
}

/**
 * Build the project read tools bound to one resolved worktree root.
 * @param root - server-resolved worktree root, or null for the static
 *   registry definitions (handlers refuse unscoped rather than guessing)
 * @returns `[projects_list, project_worktrees]` in spawn order
 */
export function createProjectTools(root: string | null,): readonly [ToolDefinition, ToolDefinition,] {
  // Bound-root confinement at worktree granularity: siblings of the bound
  // worktree are filtered out (single-entry absPath scope), not just the
  // project gate. Null root keeps an empty scope; handlers refuse first.
  const scope: ProjectScope = {
    worktreeRefs: new Set(),
    worktreeAbsPaths: new Set(root === null ? [] : [root,],),
  };

  const listTool: ToolDefinition = {
    name: PROJECTS_LIST,
    description: "List the scoped project containing this worktree (live probe, cache-stale fallback). Read-only.",
    parameters: { type: "object", properties: {}, additionalProperties: false, },
    handler: async (_params, ctx,) => {
      if (root === null) { return refusal("projects_unscoped", "project tools require a worktree-bound execution",); }
      if (!ctx?.db) { return refusal("projects_unbound", "project tools require an execution context",); }
      try {
        const summary = filterSummaryToScope(await syncProject(ctx.db, root, ledgerOwnerLaneFor(root,),), scope,);
        return { content: jsonStringifyOr({ projects: [summary,], },), isError: false, };
      } catch {
        const cached = await listCachedProjects(ctx.db, scope,);
        const own = cached.find((p,) => p.worktrees.some((w,) => w.absPath === root));
        if (own === undefined) { return refusal("project_not_found", "no cached project contains this worktree",); }
        return {
          content: jsonStringifyOr({ projects: [{ ...own, freshness: "cache-stale", },], },),
          isError: false,
        };
      }
    },
  };

  const worktreesTool: ToolDefinition = {
    name: PROJECT_WORKTREES,
    description: "Worktree summary for one project id visible from this worktree. Read-only.",
    parameters: {
      type: "object",
      properties: { projectId: { type: "string", minLength: 1, }, },
      required: ["projectId",],
      additionalProperties: false,
    },
    handler: async (params, ctx,) => {
      if (root === null) { return refusal("projects_unscoped", "project tools require a worktree-bound execution",); }
      if (!ctx?.db) { return refusal("projects_unbound", "project tools require an execution context",); }
      const projectId = typeof params.projectId === "string" ? params.projectId : "";
      if (projectId === "") { return refusal("project_id_required", "projectId is required",); }
      const summary = await syncProjectById(ctx.db, projectId, ledgerOwnerLaneFor(root,),);
      if (summary === null) { return refusal("project_not_found", `unknown project "${projectId}"`,); }
      if (!summary.worktrees.some((w,) => w.absPath === root)) {
        return refusal("scope_refused", "project is outside this worktree's scope",);
      }

      return { content: jsonStringifyOr(filterSummaryToScope(summary, scope,),), isError: false, };
    },
  };

  return [listTool, worktreesTool,];
}

/** Default `projects_list` definition (refuses without a bound root). */
export const projectsListTool = createProjectTools(null,)[0]!;
/** Default `project_worktrees` definition (refuses without a bound root). */
export const projectWorktreesTool = createProjectTools(null,)[1]!;
