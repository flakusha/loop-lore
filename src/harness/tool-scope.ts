// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * tool-scope.ts — the minimal cwd/env scope a tool context may hand to an
 * external-tool child. The richer thread-principal model belongs to another
 * lane; this contract only carries where a child runs and what env it gets.
 */
import type { ExternalToolOptions, } from "./external-tools";

/** Caller-supplied scope: an agent/subagent cwd, its own root, and its env. */
export interface ExternalToolScope {
  /** Agent/subagent cwd for the child. */
  cwd: string;
  /** Caller's own root — the child cwd must stay inside it. */
  root: string;
  /** Scoped child env; the child receives this and nothing else. */
  env: NodeJS.ProcessEnv;
  /** Explicitly shared worktree root, when the cwd lives outside `root`. */
  sharedRoot?: string;
}

/** Tool-context extension used by scoped callers. */
interface ScopedToolContext {
  scope?: ExternalToolScope;
}

/**
 * Read the optional harness scope from a tool context.
 * @param ctx - the per-call tool context
 * @returns the caller-supplied scope, or undefined when unscoped
 */
export function externalToolScope(ctx?: unknown,): ExternalToolScope | undefined {
  if (ctx === null || typeof ctx !== "object") { return undefined; }
  const scope = (ctx as ScopedToolContext).scope;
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
  ctx?: unknown,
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
