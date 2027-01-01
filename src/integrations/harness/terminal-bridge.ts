// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Client side of the ACP terminal surface: the harness asks us to spawn a
 * process and poll/kill it over the same JSON-RPC connection. Every cwd is
 * confined to the profile's sandbox root by the existing scope resolver,
 * arguments are an argv array (never a shell string), and output is bounded.
 *
 * Structured logs carry ids and counts only — never argv, cwd or output.
 */

import { type ChildProcessByStdio, spawn, } from "node:child_process";
import { randomUUID, } from "node:crypto";
import type { Readable, } from "node:stream";
import { resolveWithinScope, } from "../../harness/worktree-scope";
import { getChildLogger, } from "../../logger";
import { asRecordNonArray as asRecord, } from "./acp-base";
import { minimalChildEnv, scrubEnv, } from "./env-scrub";
import { JsonRpcRequestError, } from "./jsonrpc-process";

/** Wire methods this bridge serves. */
const TERMINAL_METHODS = [
  "terminal/create",
  "terminal/output",
  "terminal/release",
  "terminal/kill",
  "terminal/wait_for_exit",
] as const;

/** Whether `method` is a terminal method served by this bridge. */
export function isTerminalMethod(method: string,): boolean {
  return (TERMINAL_METHODS as readonly string[]).includes(method,);
}

/** Hard ceiling on retained output per terminal; extra bytes are discarded. */
export const MAX_TERMINAL_OUTPUT_BYTES = 256 * 1024;
/** Default lifetime of one terminal before it is killed. */
export const DEFAULT_TERMINAL_TIMEOUT_MS = 5 * 60 * 1000;

const MAX_ARGV_ENTRIES = 128;
const MAX_ARG_CHARS = 4096;
const INVALID_PARAMS = -32602;
const REFUSED = -32000;

/** Logger; null-safe — the bridge can be used before logger init. */
const log = (): ReturnType<typeof getChildLogger> => getChildLogger("harness-acp-terminal",);

/** Options for one connection's terminal bridge. */
export interface TerminalBridgeOptions {
  /** The profile's sandbox root — every terminal cwd is resolved against it. */
  sandboxRoot: string;
  /** Lifetime ceiling per terminal; on expiry the child is killed. */
  timeoutMs?: number;
  /** Retained output ceiling per terminal. */
  maxOutputBytes?: number;
  /** When false, terminal/create is refused (e.g. plan mode). */
  allowCreate?: () => boolean;
  /**
   * Counts one terminal request against the turn's session budget. Returns
   * null to allow it, or a refusal detail; the request is then refused.
   */
  countRequest?: (tool: string,) => string | null;
}

/** Exit status reported by ACP `terminal/output` and `terminal/wait_for_exit`. */
interface ExitStatus {
  exitCode: number | null;
  signal: string | null;
}

/** One live terminal. */
interface TerminalEntry {
  readonly id: string;
  readonly child: ChildProcessByStdio<null, Readable, Readable>;
  readonly limit: number;
  output: Buffer;
  exit: ExitStatus | null;
  timer: ReturnType<typeof setTimeout>;
  released: boolean;
  readonly waiters: Array<(status: ExitStatus,) => void>;
}

/**
 * Refuse a malformed call with a fixed, payload-free message.
 * @throws {JsonRpcRequestError} always
 */
function refuse(message: string, code = INVALID_PARAMS,): never {
  throw new JsonRpcRequestError(message, code,);
}

/**
 * Build the spawn argv from the ACP (`command` + `args`) or array form.
 * A bare string is refused: there is no shell to interpolate into.
 * @throws {JsonRpcRequestError} when the argv is missing, oversized or malformed
 */
function normalizeArgv(command: unknown, args: unknown,): string[] {
  const raw = Array.isArray(command,)
    ? command
    : typeof command === "string" && Array.isArray(args,)
    ? [command, ...args,]
    : null;

  if (
    raw === null || raw.length === 0 || raw.length > MAX_ARGV_ENTRIES ||
    !raw.every((part,) =>
      typeof part === "string" && part.length > 0 && part.length <= MAX_ARG_CHARS && !part.includes("\0",)
    )
  ) {
    return refuse("terminal/create requires an argv array",);
  }

  return raw as string[];
}

/** A positive bounded integer from a number or ACP's decimal-string form. */
function positiveInt(value: unknown, fallback: number, max: number,): number {
  const n = typeof value === "string" && /^\d+$/.test(value,) ? Number(value,) : value;
  return typeof n === "number" && Number.isInteger(n,) && n > 0 && n <= max ? n : fallback;
}

/**
 * One connection's terminal registry.
 * @throws {JsonRpcRequestError} on malformed params or an out-of-scope cwd
 */
export class TerminalBridge {
  private readonly entries = new Map<string, TerminalEntry>();
  private readonly opts:
    & Required<Pick<TerminalBridgeOptions, "timeoutMs" | "maxOutputBytes">>
    & TerminalBridgeOptions;

  /** @param options - sandbox root and optional output/timeout ceilings */
  constructor(options: TerminalBridgeOptions,) {
    this.opts = {
      ...options,
      timeoutMs: positiveInt(options.timeoutMs, DEFAULT_TERMINAL_TIMEOUT_MS, 24 * 60 * 60 * 1000,),
      maxOutputBytes: positiveInt(options.maxOutputBytes, MAX_TERMINAL_OUTPUT_BYTES, 8 * 1024 * 1024,),
    };
  }

  /**
   * Serve one server-originated terminal request.
   * @param method - one of the served terminal methods
   * @param params - raw request params
   * @returns the ACP result payload
   * @throws {JsonRpcRequestError} on invalid params, unsupported method or scope escape
   */
  async handle(method: string, params: unknown,): Promise<unknown> {
    if (!isTerminalMethod(method,)) {
      return refuse("unsupported terminal method", -32601,);
    }

    const tool = method.replace("/", "_",);
    const detail = this.opts.countRequest?.(tool,) ?? null;
    if (detail !== null) { return refuse(`budget_exceeded (${tool}): ${detail}`, REFUSED,); }

    if (method === "terminal/create") { return this.create(params,); }

    const entry = this.entry(params,);
    switch (method) {
      case "terminal/output":
        return {
          output: entry.output.toString("utf8",),
          truncated: entry.output.length >= entry.limit,
          ...(entry.exit ? { exitStatus: entry.exit, } : {}),
        };
      case "terminal/wait_for_exit": {
        if (entry.exit) { return { exitStatus: entry.exit, }; }
        const { promise, resolve, } = Promise.withResolvers<{ exitStatus: ExitStatus }>();
        entry.waiters.push((status,) => resolve({ exitStatus: status, },));
        return promise;
      }

      case "terminal/kill":
        this.terminate(entry,);
        return {};
      case "terminal/release":
        // ACP release detaches the caller. Keep the entry until close so a
        // disconnect can still kill the child (no orphaned process).
        entry.released = true;
        return {};
      default:
        return refuse("unsupported terminal method", -32601,);
    }
  }

  /** Kill every tracked terminal. Idempotent; called on transport teardown. */
  close(): void {
    for (const entry of [...this.entries.values(),]) { this.terminate(entry,); }
    this.entries.clear();
  }

  /**
   * Spawn one terminal. The cwd is resolved through the profile's scope
   * resolver; a relative cwd is interpreted inside the root, an absolute
   * escape is refused. Caller env is ignored — only the scrubbed allowlist
   * reaches the child.
   * @param params - raw `terminal/create` params
   * @returns `{ terminalId }`
   * @throws {JsonRpcRequestError} on invalid argv, out-of-scope cwd or spawn failure
   */
  private async create(params: unknown,): Promise<{ terminalId: string }> {
    if (this.opts.allowCreate?.() === false) {
      return refuse("terminal execution is not permitted in the current mode", REFUSED,);
    }

    const request = asRecord(params,);
    if (request === null) { return refuse("terminal/create requires params",); }

    const argv = normalizeArgv(request.command, request.args,);
    const cwd = await this.resolveCwd(request.cwd,);
    if (this.entries.size >= 256) { return refuse("too many live terminals", REFUSED,); }
    const id = randomUUID();

    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(argv[0]!, argv.slice(1,), {
        cwd,
        env: scrubEnv(minimalChildEnv(),),
        shell: false,
        stdio: ["ignore", "pipe", "pipe",],
      },);
    } catch {
      return refuse("terminal/create could not spawn", REFUSED,);
    }

    const entry: TerminalEntry = {
      id,
      child,
      limit: this.opts.maxOutputBytes,
      output: Buffer.alloc(0,),
      exit: null,
      timer: setTimeout(() => {
        log()?.warn("terminal timed out", { terminalId: id, timeoutMs: this.opts.timeoutMs, },);
        this.terminate(entry,);
      }, this.opts.timeoutMs,),
      released: false,
      waiters: [],
    };

    this.entries.set(id, entry,);

    child.stdout.on("data", (chunk: Buffer,) => this.append(entry, chunk,),);
    child.stderr.on("data", (chunk: Buffer,) => this.append(entry, chunk,),);
    child.on("error", () => this.finish({ entry, code: null, signal: "spawn_error", },),);
    child.on("close", (code, signal,) => this.finish({ entry, code, signal, },),);

    log()?.info("terminal created", { terminalId: id, argvCount: argv.length, },);
    return { terminalId: id, };
  }

  /**
   * Resolve a terminal cwd against the profile root.
   * @throws {JsonRpcRequestError} when the cwd escapes the sandbox root
   */
  private async resolveCwd(raw: unknown,): Promise<string> {
    if (raw !== undefined && typeof raw !== "string") { return refuse("terminal/create invalid cwd",); }
    try {
      return await resolveWithinScope(this.opts.sandboxRoot, raw === undefined || raw === "" ? "." : raw,);
    } catch {
      return refuse("terminal/create cwd is outside the sandbox root", REFUSED,);
    }
  }

  /** Append up to the byte ceiling; count dropped bytes without echoing them. */
  private append(entry: TerminalEntry, chunk: Buffer,): void {
    const room = entry.limit - entry.output.length;
    if (room > 0) { entry.output = Buffer.concat([entry.output, chunk.subarray(0, room,),],); }
    if (chunk.length > room) {
      log()?.warn("terminal output truncated", { terminalId: entry.id, droppedBytes: chunk.length - room, },);
    }
  }

  /** Look up a terminal by id. */
  private entry(params: unknown,): TerminalEntry {
    const id = asRecord(params,)?.terminalId;
    const entry = typeof id === "string" ? this.entries.get(id,) : undefined;
    if (!entry || entry.released) { return refuse("unknown terminal id",); }
    return entry;
  }

  /** Kill one child and drop it from the registry. */
  private terminate(entry: TerminalEntry,): void {
    clearTimeout(entry.timer,);
    entry.child.kill("SIGKILL",);
    this.finish({ entry, code: null, signal: "killed", },);
  }

  /** Record an exit once and release every `wait_for_exit` caller. */
  private finish(input: {
    entry: TerminalEntry;
    code: number | null;
    signal: string | null;
  },): void {
    const { entry, code, signal, } = input;
    if (entry.exit !== null) { return; }
    entry.exit = { exitCode: code, signal, };
    clearTimeout(entry.timer,);
    for (const resolve of entry.waiters.splice(0,)) { resolve(entry.exit,); }
    log()?.info("terminal exited", { terminalId: entry.id, exitCode: code, },);
  }
}
