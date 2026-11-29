// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// spawn-logged.ts — the ONE spawn mechanism for auto-started external
// servers. Spawns with piped stdout/stderr and drains both streams into the
// logger child at debug level.
//
// Why pipes + a reader, not "inherit": the TUI paints the process terminal
// (src/tui/app.ts:350-357 routes every log away from the console because an
// interleaved write corrupts the paint), so inherited child output would
// corrupt the screen in TUI mode. And why a reader at all: an unread pipe
// fills its ~64KB kernel buffer and the child blocks on write minutes after
// boot (BUG-auto-started-servers-block-on-a-full-stdout-stderr-pipe-nobo).
//
// Backpressure-safe by construction: pipeTo pushes chunks into the
// WritableStream, which applies consumer backpressure — nothing buffers
// unboundedly. Stream errors are caught exactly once per stream.

import { spawn, } from "bun";
import type { Subprocess, } from "bun";
import type { Logger, } from "../../logger";
import type { ServerExternalHost, } from "./types";

/** Per-line length cap for child output; longer lines are truncated. */
const LINE_CAP = 4096;
/** Marker appended to truncated lines. */
const TRUNCATED = "…[truncated]";

/** Arguments for {@link spawnLogged}. */
export interface SpawnLoggedOptions {
  /** argv of the child process. */
  cmd: string[];
  /** Stable child name used in log bindings (e.g. "llama-cpp"). */
  name: string;
  /** Manager runtime state; supplies the logger. */
  host: ServerExternalHost;
}

/**
 * Spawn a child with piped stdout/stderr and drain both into
 * `host.log.child({ module: "server-external", child: name })` at debug
 * level. Line-based: each newline-terminated line is logged once, capped at
 * 4096 chars (longer lines truncated with a marker). The returned subprocess
 * is exactly what the bare `spawn` would have returned.
 * @param options - argv, child name and the host carrying the logger
 * @returns the spawned subprocess with both streams being consumed
 */
export function spawnLogged(options: SpawnLoggedOptions,): Subprocess {
  const proc = spawn({ cmd: options.cmd, stdout: "pipe", stderr: "pipe", },);
  const child = childLogger(options.host, options.name,);
  drainInto(proc.stdout, `${options.name} stdout`, child,);
  drainInto(proc.stderr, `${options.name} stderr`, child,);
  return proc;
}

/**
 * Resolve the logger child for one auto-started server. Falls back to the
 * base logger when the host logger carries no `child()` (some test hosts
 * stub the logger with plain methods only).
 * @param host - manager runtime state
 * @param name - stable child name for the log bindings
 * @returns the logger receiving the drained lines
 */
function childLogger(host: ServerExternalHost, name: string,): Logger {
  const log = host.log;
  return typeof log.child === "function"
    ? log.child({ module: "server-external", child: name, },)
    : log;
}

/**
 * Pipe one child stream into the logger, line by line, with a hard per-line
 * cap. `pipeTo` propagates reader backpressure to the child, so a slow
 * logger slows the drain instead of buffering the child output in memory.
 * Stream errors are logged once and swallowed — a dead log sink must not
 * crash the server supervisor.
 * @param stream - the child stream (stdout or stderr)
 * @param streamName - label used in error logs
 * @param child - the logger child receiving debug lines
 */
function drainInto(stream: ReadableStream<Uint8Array> | null, streamName: string, child: Logger,): void {
  if (stream === null) { return; }
  const splitter = new LineSplitter((line,) => child.debug(line,));
  const target = new WritableStream<Uint8Array>({
    write(chunk,) {
      splitter.push(chunk,);
    },
    close() {
      splitter.flush();
    },
  },);

  stream.pipeTo(target,).catch((error: unknown,) => {
    const reason = error instanceof Error ? error.message : String(error,);
    child.warn(`${streamName} drain failed: ${reason}`,);
  },);
}

/** Stateful UTF-8 line splitter with a per-line cap. */
class LineSplitter {
  readonly #emit: (line: string,) => void;
  readonly #decoder = new TextDecoder();
  #pending = "";

  constructor(emit: (line: string,) => void,) {
    this.#emit = emit;
  }

  /** Feed one chunk; every complete line is emitted (capped). */
  push(chunk: Uint8Array,): void {
    this.#pending += this.#decoder.decode(chunk, { stream: true, },);
    this.#drainLines(false,);
  }

  /** Emit any trailing partial line (stream closed mid-line). */
  flush(): void {
    this.#pending += this.#decoder.decode();
    this.#drainLines(true,);
  }

  #drainLines(final: boolean,): void {
    for (;;) {
      const nl = this.#pending.indexOf("\n",);
      if (nl === -1) {
        if (final && this.#pending !== "") {
          this.#emit(cap(this.#pending,),);
          this.#pending = "";
        }

        return;
      }

      const line = this.#pending.slice(0, nl,);
      this.#pending = this.#pending.slice(nl + 1,);
      this.#emit(cap(line,),);
    }
  }
}

/**
 * Cap a line at {@link LINE_CAP} chars, marking the truncation.
 * @param line - raw line
 * @returns the line, capped with a marker when longer than the cap
 */
function cap(line: string,): string {
  return line.length > LINE_CAP ? line.slice(0, LINE_CAP,) + TRUNCATED : line;
}
