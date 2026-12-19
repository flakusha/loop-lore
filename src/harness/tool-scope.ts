// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * tool-scope.ts - the minimal cwd/env scope a tool context may hand to an
 * external-tool child. The richer thread-principal model belongs to another
 * lane; this contract only carries where a child runs and what env it gets.
 */
import type { ToolScope, } from "../plugins/types";
import type { ExternalToolOptions, } from "./external-tools";

/** Caller-supplied scope: an agent/subagent cwd, its own root, and its env. */
export type ExternalToolScope = ToolScope;

/** Tool-context slice read by the scope helpers. */
interface ScopedToolContext {
  scope?: ToolScope;
}

/**
 * Read the optional harness scope from a tool context.
 * @param ctx - the per-call tool context
 * @returns the caller-supplied scope, or undefined when unscoped
 */
export function externalToolScope(ctx?: ScopedToolContext | null,): ExternalToolScope | undefined {
  if (ctx === null || typeof ctx !== "object") { return undefined; }
  const scope = ctx.scope;
  if (
    scope === undefined || typeof scope.cwd !== "string" || typeof scope.root !== "string" ||
    scope.env === null || typeof scope.env !== "object"
  ) { return undefined; }

  return scope;
}

/**
 * Turn a tool context's scope into per-call spawn options. Unscoped calls keep
 * the builder's options unchanged.
 * @param options - the tool's builder options
 * @param ctx - the per-call tool context
 * @returns options for this call
 */
export function scopedSpawnOptions(
  options: ExternalToolOptions,
  ctx?: ScopedToolContext | null,
): ExternalToolOptions {
  const scope = externalToolScope(ctx,);
  if (scope === undefined) { return options; }

  return {
    ...options,
    cwd: scope.cwd,
    env: scope.env,
    allowedRoot: scope.root,
    ...(scope.sharedRoot === undefined ? {} : { sharedRoot: scope.sharedRoot, }),
  };
}
