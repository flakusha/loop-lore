// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ast-grep-executor.ts — injectable argv-only executor for the ast-grep CLI.
 *
 * Reuses the repo's ExternalSpawn contract and scrubbed env; no shell, no
 * network and no dependency. The timer is injectable so tests create none.
 */
import { redactRemoteUrl, } from "../agent/api/remote-redact";
import { scrubEnv, } from "../integrations/harness/env-scrub";
import type { AstGrepExecutionResult, AstGrepExecutor, } from "./ast-grep-cli";
import {
  DEFAULT_TIMEOUT_MS,
  type ExternalProcess,
  type ExternalSpawn,
  MAX_EXTERNAL_OUTPUT_BYTES,
  readCappedText,
} from "./external-tools";

/** Fixed binary — caller argv can never select another executable. */
export const AST_GREP_BINARY = "ast-grep";

/** Injectable deadline: tests pass a never-resolving promise, no real timer. */
export interface AstGrepDeadline {
  promise: Promise<never>;
  cancel(): void;
}

export interface AstGrepExecutorOptions {
  spawn?: ExternalSpawn;
  deadline?: (timeoutMs: number,) => AstGrepDeadline;
  maxOutputChars?: number;
}

function timerDeadline(timeoutMs: number,): AstGrepDeadline {
  const { promise, reject, } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error(`ast-grep timed out after ${timeoutMs}ms`,),), timeoutMs,);
  return { promise, cancel: () => clearTimeout(timer,), };
}

/**
 * Read a child stream up to the character cap without buffering it whole.
 * @throws when the child stream errors mid-read
 */
export async function readCapped(stream: ReadableStream<Uint8Array>, limit: number,): Promise<string> {
  const { text, } = await readCappedText(stream, limit,);
  return text;
}

function boundedMessage(error: unknown,): string {
  const text = error instanceof Error ? error.message : String(error,);
  return redactRemoteUrl(text,).slice(0, 2_000,);
}

function failure(stderr: string,): AstGrepExecutionResult {
  return { stdout: "", stderr, exitCode: -1, };
}

/**
 * Build the CLI executor over an injected spawn seam.
 * @returns an executor that reports spawn/read faults as typed results
 */
// ponytail: one child per query — no process pool; add one only if spawn cost is measured.
export function createAstGrepExecutor(options: AstGrepExecutorOptions = {},): AstGrepExecutor {
  const spawn = options.spawn ?? ((opts,) => Bun.spawn(opts,) as unknown as ExternalProcess);
  const makeDeadline = options.deadline ?? timerDeadline;
  const limit = Math.max(1, options.maxOutputChars ?? MAX_EXTERNAL_OUTPUT_BYTES,);

  return async (request,) => {
    if (request.argv[0] !== AST_GREP_BINARY) {
      return failure("ast-grep executor requires the fixed ast-grep argv",);
    }

    let child: ExternalProcess;
    try {
      child = spawn({
        cmd: [...request.argv,],
        cwd: request.cwd,
        env: scrubEnv(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },);
    } catch (error) {
      return failure(boundedMessage(error,),);
    }

    const deadline = makeDeadline(request.timeoutMs > 0 ? request.timeoutMs : DEFAULT_TIMEOUT_MS,);
    try {
      await Promise.race([child.exited, deadline.promise,],);
      const stdout = await readCapped(child.stdout, limit,);
      const stderr = await readCapped(child.stderr, limit,);
      return { stdout, stderr, exitCode: await child.exited, };
    } catch (error) {
      child.kill();
      // Escalate: a SIGTERM-ignoring child must not outlive the call.
      const hard = setTimeout(() => {
        try {
          child.kill("SIGKILL",);
        } catch {
          // already gone
        }
      }, 250,);

      // Drain boundedly so a killed child doesn't block on a full pipe.
      const drained = Promise.allSettled([
        readCapped(child.stdout, limit,),
        readCapped(child.stderr, limit,),
        child.exited,
      ],);

      const giveUp = Promise.withResolvers<void>();
      const giveUpTimer = setTimeout(giveUp.resolve, 500,);
      await Promise.race([drained, giveUp.promise,],);
      clearTimeout(giveUpTimer,);
      clearTimeout(hard,);
      return failure(boundedMessage(error,),);
    } finally {
      deadline.cancel();
    }
  };
}
