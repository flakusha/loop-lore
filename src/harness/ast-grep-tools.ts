// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ast-grep-tools.ts — opt-in model-facing structural search/rewrite tools.
 *
 * Both tools route through the bounded ast-grep CLI service. The rewrite tool
 * is the only caller that grants `allowWrite`; role gating lives in the
 * registry and provider gate, not here.
 */
import fs from "node:fs";
import type { ToolDefinition, ToolResult, } from "../plugins/types";
import { jsonStringifyOr, } from "../utils";
import { isWithinReal, } from "../utils/realpath-within";
import { type AstGrepExecutor, type AstGrepQuery, createAstGrepCli, } from "./ast-grep-cli";
import { createAstGrepExecutor, } from "./ast-grep-executor";
import { DEFAULT_TIMEOUT_MS, errorResult, } from "./external-tools";
import type { ExternalSpawn, } from "./external-tools";
import { externalToolScope, } from "./tool-scope";

/** Canonical names — referenced by the registry, gate, catalog and tests. */
export const AST_GREP_SEARCH = "ast_grep_search";
export const AST_GREP_REWRITE = "ast_grep_rewrite";

export interface AstGrepToolOptions {
  execute?: AstGrepExecutor;
  cwd?: string;
  timeoutMs?: number;
  spawn?: ExternalSpawn;
}

function optionalString(params: Record<string, unknown>, key: string,): string | undefined {
  const value = params[key];
  return typeof value === "string" ? value : undefined;
}

function pathsOf(params: Record<string, unknown>,): readonly string[] | undefined {
  if (!Array.isArray(params.paths,)) { return undefined; }
  return params.paths.filter((path,): path is string => typeof path === "string");
}

async function runCli(
  options: AstGrepToolOptions,
  label: string,
  query: AstGrepQuery,
  allowWrite = false,
): Promise<ToolResult> {
  const cli = createAstGrepCli({
    execute: options.execute ?? createAstGrepExecutor({ spawn: options.spawn, },),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(allowWrite ? { allowWrite: true, } : {}),
  },);

  const result = await cli.query(query,);
  if (!result.ok) {
    return errorResult(`${label} refused: ${result.error.code}: ${result.error.message}`,);
  }

  return {
    content: jsonStringifyOr({ items: result.items, truncated: result.truncated, },),
    metadata: { tool: label, },
  };
}

const sharedProperties = {
  pattern: { type: "string", minLength: 1, description: "AST pattern to match.", },
  paths: {
    type: "array",
    items: { type: "string", minLength: 1, },
    description: "Paths relative to the harness root; absolute/escaping paths are denied.",
  },
  language: { type: "string", minLength: 1, description: "ast-grep language identifier.", },
};

/**
 * Resolve the root for one call: scope cwd when the caller supplied a harness
 * scope, otherwise the builder cwd. A scoped cwd outside its allowed root is
 * refused before the CLI sees it.
 */
function resolveRoot(
  options: AstGrepToolOptions,
  ctx: Parameters<typeof externalToolScope>[0],
  label: string,
): string | ToolResult {
  const scope = externalToolScope(ctx,);
  if (scope === undefined) { return options.cwd ?? process.cwd(); }

  try {
    const allowed = fs.realpathSync(scope.sharedRoot ?? scope.root,);
    const root = fs.realpathSync(scope.cwd,);
    if (!isWithinReal(allowed, root,)) {
      return errorResult(`${label} scope cwd escapes the allowed root`,);
    }

    return root;
  } catch {
    return errorResult(`${label} scope cwd is invalid`,);
  }
}

/**
 * Build the read-only structural search tool.
 * @returns the tool definition
 */
export function createAstGrepSearchTool(options: AstGrepToolOptions = {},): ToolDefinition {
  return {
    name: AST_GREP_SEARCH,
    description:
      "Structurally search source with the vendored ast-grep CLI. Pass {pattern, paths?, language?}; paths are relative to the harness root. Read-only: no rewrite is ever passed.",
    parameters: {
      type: "object",
      properties: sharedProperties,
      required: ["pattern",],
      additionalProperties: false,
    },
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    handler: async (params, ctx,): Promise<ToolResult> => {
      const pattern = optionalString(params, "pattern",);
      if (pattern === undefined || pattern.trim().length === 0) {
        return errorResult(`${AST_GREP_SEARCH} requires a non-empty pattern`,);
      }

      const root = resolveRoot(options, ctx, AST_GREP_SEARCH,);
      if (typeof root !== "string") { return root; }

      const paths = pathsOf(params,);
      const language = optionalString(params, "language",);
      return runCli(options, AST_GREP_SEARCH, {
        root,
        pattern,
        ...(paths === undefined ? {} : { paths, }),
        ...(language === undefined ? {} : { language, }),
      },);
    },
  };
}

/**
 * Build the write-classified structural rewrite tool.
 * @returns the tool definition
 */
export function createAstGrepRewriteTool(options: AstGrepToolOptions = {},): ToolDefinition {
  return {
    name: AST_GREP_REWRITE,
    description:
      "Rewrite matching AST nodes with the vendored ast-grep CLI. Pass {pattern, rewrite, paths?, language?}; paths are relative to the harness root. Write-gated: a scoped subagent inherits it only with an explicit write grant.",
    parameters: {
      type: "object",
      properties: {
        ...sharedProperties,
        rewrite: { type: "string", minLength: 1, description: "Replacement text.", },
      },
      required: ["pattern", "rewrite",],
      additionalProperties: false,
    },
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    handler: async (params, ctx,): Promise<ToolResult> => {
      const pattern = optionalString(params, "pattern",);
      const rewrite = optionalString(params, "rewrite",);
      if (pattern === undefined || pattern.trim().length === 0) {
        return errorResult(`${AST_GREP_REWRITE} requires a non-empty pattern`,);
      }

      if (rewrite === undefined || rewrite.length === 0) {
        return errorResult(`${AST_GREP_REWRITE} requires a rewrite string`,);
      }

      const root = resolveRoot(options, ctx, AST_GREP_REWRITE,);
      if (typeof root !== "string") { return root; }

      const paths = pathsOf(params,);
      const language = optionalString(params, "language",);
      return runCli(options, AST_GREP_REWRITE, {
        root,
        pattern,
        rewrite,
        ...(paths === undefined ? {} : { paths, }),
        ...(language === undefined ? {} : { language, }),
      }, true,);
    },
  };
}

/** Default definitions used by the opt-in external tool set. */
export const astGrepSearchTool = createAstGrepSearchTool();
export const astGrepRewriteTool = createAstGrepRewriteTool();
