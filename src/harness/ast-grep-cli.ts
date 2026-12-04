// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ast-grep-cli.ts — stateless CLI complement for cheap structural search.
 *
 * Serena stays at the MCP level. This module only builds argv and bounds the
 * result; the caller injects the executor (no spawn, sockets or timers here).
 */
import { realpathSync, } from "node:fs";
import { isAbsolute, resolve, } from "node:path";
import { jsonStringifyOr, safeJsonParse, } from "../utils";
import { isWithinReal, } from "../utils/realpath-within";
import { DEFAULT_TIMEOUT_MS, MAX_EXTERNAL_OUTPUT_BYTES, } from "./external-tools";

const DEFAULT_MAX_ITEMS = 8;
const DEFAULT_MAX_CHARS_PER_ITEM = 2_000;
const MAX_CLI_ARGS_CHARS = 32 * 1024;
const LANGUAGE_PATTERN = /^[a-zA-Z][a-zA-Z0-9+#_-]*$/;

/** One argv-only invocation handed to the injected executor. */
export interface AstGrepExecution {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
}

/** Bounded process result; every field is optional except stdout. */
export interface AstGrepExecutionResult {
  readonly stdout: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

/** All side effects live here; this service never spawns a process itself. */
export type AstGrepExecutor = (
  request: AstGrepExecution,
) => AstGrepExecutionResult | Promise<AstGrepExecutionResult>;

/** Fail-closed reasons a query never reaches the executor. */
export type AstGrepCliErrorCode =
  | "invalid_root"
  | "pattern_denied"
  | "path_denied"
  | "language_denied"
  | "write_denied"
  | "args_too_large"
  | "exec_failed";

export interface AstGrepCliError {
  code: AstGrepCliErrorCode;
  message: string;
}

/** Bounded success: at most `maxItems` items, each capped at `maxCharsPerItem`. */
export interface AstGrepCliSuccess {
  ok: true;
  items: readonly string[];
  /** True when a line, a character budget or an item was cut. */
  truncated: boolean;
}

export interface AstGrepCliFailure {
  ok: false;
  error: AstGrepCliError;
}

/** Refusals are values, never throws. */
export type AstGrepCliResult = AstGrepCliSuccess | AstGrepCliFailure;

/** Untrusted caller input; paths are relative to `root`. */
export interface AstGrepQuery {
  root: string;
  pattern: string;
  paths?: readonly string[];
  language?: string;
  rewrite?: string;
}

export interface AstGrepCliOptions {
  execute: AstGrepExecutor;
  /** Injected canonicalizer; defaults to `realpathSync` (no process spawn). */
  canonicalizeRoot?: (root: string,) => string;
  /** Total stdout ceiling (default 64 KiB, shared with external tools). */
  maxOutputChars?: number;
  /** Maximum returned matches (default 8). */
  maxItems?: number;
  /** Maximum characters per match (default 2000). */
  maxCharsPerItem?: number;
  /** Forwarded to the executor (default 20 s). */
  timeoutMs?: number;
  /** Explicit opt-in for rewrite argv; gating is the caller's decision. */
  allowWrite?: boolean;
}

export interface AstGrepCli {
  query(params: AstGrepQuery,): Promise<AstGrepCliResult>;
}

function errorResult(code: AstGrepCliErrorCode, message: string,): AstGrepCliFailure {
  return { ok: false, error: { code, message, }, };
}

function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** Parse `--json=stream` lines, tolerating plain text when JSON is absent. */
function boundedItems(
  stdout: string,
  maxOutputChars: number,
  maxItems: number,
  maxCharsPerItem: number,
): AstGrepCliSuccess {
  const overBudget = stdout.length > maxOutputChars;
  const source = overBudget ? stdout.slice(0, maxOutputChars,) : stdout;
  const items: string[] = [];
  let truncated = overBudget;

  for (const line of source.split("\n",)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) { continue; }
    if (items.length >= maxItems) {
      truncated = true;
      break;
    }

    let text = trimmed;
    const parsed = safeJsonParse<unknown>(trimmed,);
    if (parsed.ok) {
      const record = asRecord(parsed.value,);
      text = typeof record?.text === "string" ? record.text : jsonStringifyOr(parsed.value,);
    }

    if (text.length > maxCharsPerItem) {
      truncated = true;
      text = text.slice(0, maxCharsPerItem,);
    }

    items.push(text,);
  }

  return { ok: true, items, truncated, };
}

/**
 * Build the CLI adapter over an injected executor.
 * @returns a `query` that reports every refusal as a typed error value
 */
// ponytail: stateless CLI only — no cross-file reference graph; write gating is caller-supplied and the executor owns any real side effects.
export function createAstGrepCli(options: AstGrepCliOptions,): AstGrepCli {
  const canonicalize = options.canonicalizeRoot ?? realpathSync;
  const maxOutputChars = Math.max(1, options.maxOutputChars ?? MAX_EXTERNAL_OUTPUT_BYTES,);
  const maxItems = Math.max(1, options.maxItems ?? DEFAULT_MAX_ITEMS,);
  const maxCharsPerItem = Math.max(1, options.maxCharsPerItem ?? DEFAULT_MAX_CHARS_PER_ITEM,);
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS,);

  return {
    async query(params: AstGrepQuery,): Promise<AstGrepCliResult> {
      let root: string;
      try {
        root = canonicalize(params.root,);
      } catch {
        return errorResult("invalid_root", "Cannot canonicalize root",);
      }

      if (params.pattern.trim().length === 0) {
        return errorResult("pattern_denied", "Pattern must not be empty",);
      }

      for (const path of params.paths ?? []) {
        if (
          path.length === 0 || path.startsWith("-",) || isAbsolute(path,) || !isWithinReal(root, resolve(root, path,),)
        ) {
          return errorResult("path_denied", `Path escapes root: ${path.slice(0, 200,)}`,);
        }
      }

      if (params.language !== undefined && !LANGUAGE_PATTERN.test(params.language,)) {
        return errorResult("language_denied", "Invalid language identifier",);
      }

      if (params.rewrite !== undefined && options.allowWrite !== true) {
        return errorResult("write_denied", "Rewrite requires allowWrite",);
      }

      const argv: string[] = ["ast-grep", "run", "-p", params.pattern, "--json=stream",];
      if (params.language !== undefined) { argv.push("--lang", params.language,); }
      if (params.paths !== undefined) { argv.push(...params.paths,); }
      if (params.rewrite !== undefined) { argv.push("-r", params.rewrite, "-U",); }

      const argChars = argv.reduce((total, arg,) => total + arg.length + 1, 0,);
      if (argChars > MAX_CLI_ARGS_CHARS) {
        return errorResult("args_too_large", "ast-grep arguments exceed 32 KiB",);
      }

      let result: AstGrepExecutionResult;
      try {
        result = await options.execute({ argv, cwd: root, timeoutMs, },);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error,);
        return errorResult("exec_failed", message.slice(0, maxCharsPerItem,),);
      }

      // Context7-verified: exit 0 means matches, exit 1 means no matches.
      const exitCode = result.exitCode ?? 0;
      if (exitCode !== 0 && exitCode !== 1) {
        const stderr = (result.stderr ?? "").slice(0, maxCharsPerItem,);
        return errorResult("exec_failed", `ast-grep exited ${exitCode}${stderr ? `: ${stderr}` : ""}`,);
      }

      return boundedItems(result.stdout, maxOutputChars, maxItems, maxCharsPerItem,);
    },
  };
}
