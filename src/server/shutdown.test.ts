// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression for the `start.ts` shutdown extraction: registration stays a
 * pure wiring step. `process.on` is stubbed so no signal or exit handler runs.
 */
import { describe, expect, test, } from "bun:test";
import { getJobJournal, type JobJournal, setJobJournal, } from "../services/job-journal";
import { registerShutdownHandlers, } from "./shutdown";

describe("registerShutdownHandlers", () => {
  test("registers exit and signal handlers without invoking them", () => {
    const events: string[] = [];
    const originalOn = process.on;
    const recordingOn = ((event: string,) => {
      events.push(event,);
      return process;
    }) as typeof process.on;

    (process as unknown as { on: typeof process.on }).on = recordingOn;

    try {
      registerShutdownHandlers({
        domainConfigWatcher: undefined,
        backgroundServices: { stop: () => {}, },
        serverManager: { stopAll: async () => {}, killAllSync: () => {}, },
        stdioProxy: undefined,
        httpServer: { stop: () => {}, },
        httpsServer: undefined,
        logger: { flush: async () => {}, fatal: () => {}, } as never,
      },);
    } finally {
      (process as unknown as { on: typeof process.on }).on = originalOn;
    }

    expect(events,).toContain("exit",);
    expect(events,).toContain("SIGTERM",);
    expect(events,).toContain("SIGINT",);
    expect(events,).toContain("uncaughtException",);
    expect(events,).toContain("unhandledRejection",);
  });
});

describe("graceful shutdown journal drain", () => {
  test("awaits queued journal writes before stopping servers or exiting", async () => {
    const previousJournal = getJobJournal();
    // process.on/exit are swapped for the duration of this test only.
    const proc = process as unknown as { on: typeof process.on; exit: typeof process.exit };
    const originalOn = proc.on;
    const originalExit = proc.exit;
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const order: string[] = [];
    const exitCodes: number[] = [];
    const drained = Promise.withResolvers<void>();
    const flushStarted = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();

    try {
      proc.on = ((event: string, handler: (...args: unknown[]) => void,) => {
        handlers.set(event, handler,);
        return process;
      }) as typeof process.on;

      proc.exit = ((code?: number,) => {
        exitCodes.push(code ?? 0,);
        exited.resolve();
      }) as typeof process.exit;

      const journal: JobJournal = {
        put() {},
        release() {},
        async flush() {
          order.push("journal-flush",);
          flushStarted.resolve();
          await drained.promise;
          order.push("journal-drained",);
        },
      };

      setJobJournal(journal,);

      registerShutdownHandlers({
        domainConfigWatcher: undefined,
        backgroundServices: {
          stop: () => {
            order.push("services-stop",);
          },
        },
        serverManager: {
          stopAll: async () => {
            order.push("servers-stop",);
          },
          killAllSync: () => {},
        },
        stdioProxy: undefined,
        httpServer: { stop: () => {}, },
        httpsServer: undefined,
        logger: {
          flush: async () => {
            order.push("logger-flush",);
          },
          fatal: () => {},
        } as never,
      }, { installCrashHandlers: false, },);

      const sigterm = handlers.get("SIGTERM",);
      expect(sigterm,).toBeDefined();
      sigterm?.();
      await flushStarted.promise;

      expect([...order,],).toEqual(["services-stop", "journal-flush",],);
      expect(exitCodes,).toEqual([],);

      drained.resolve();
      await exited.promise;

      expect(order,).toEqual([
        "services-stop",
        "journal-flush",
        "journal-drained",
        "servers-stop",
        "logger-flush",
      ],);

      expect(exitCodes,).toEqual([0,],);
    } finally {
      drained.resolve();
      exited.resolve();
      await exited.promise;
      proc.on = originalOn;
      proc.exit = originalExit;
      setJobJournal(previousJournal,);
    }
  });
});

describe("graceful shutdown journal flush failure", () => {
  test("continues teardown after a rejected journal flush", async () => {
    const previousJournal = getJobJournal();
    const proc = process as unknown as { on: typeof process.on; exit: typeof process.exit };
    const originalOn = proc.on;
    const originalExit = proc.exit;
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const order: string[] = [];
    const logged: string[] = [];
    const exited = Promise.withResolvers<void>();

    try {
      proc.on = ((event: string, handler: (...args: unknown[]) => void,) => {
        handlers.set(event, handler,);
        return process;
      }) as typeof process.on;

      proc.exit = ((code?: number,) => {
        order.push(`exit:${code ?? 0}`,);
        exited.resolve();
      }) as typeof process.exit;

      setJobJournal({
        put() {},
        release() {},
        async flush() {
          order.push("journal-flush",);
          throw new Error("flush failed",);
        },
      },);

      registerShutdownHandlers({
        domainConfigWatcher: undefined,
        backgroundServices: {
          stop: () => {
            order.push("services-stop",);
          },
        },
        serverManager: {
          stopAll: async () => {
            order.push("servers-stop",);
          },
          killAllSync: () => {},
        },
        stdioProxy: undefined,
        httpServer: {
          stop: () => {
            order.push("http-stop",);
          },
        },
        httpsServer: undefined,
        logger: {
          flush: async () => {
            order.push("logger-flush",);
          },
          error: (message: string,) => {
            logged.push(message,);
          },
        } as never,
      }, { installCrashHandlers: false, },);

      handlers.get("SIGTERM",)?.();
      await exited.promise;

      expect(order,).toEqual([
        "services-stop",
        "journal-flush",
        "servers-stop",
        "http-stop",
        "logger-flush",
        "exit:0",
      ],);

      expect(logged.length,).toBe(1,);
    } finally {
      exited.resolve();
      proc.on = originalOn;
      proc.exit = originalExit;
      setJobJournal(previousJournal,);
    }
  });
});

describe("graceful shutdown global timeout", () => {
  test("forces a non-zero exit when server teardown hangs", async () => {
    const proc = process as unknown as { on: typeof process.on; exit: typeof process.exit };
    const originalOn = proc.on;
    const originalExit = proc.exit;
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const exitCodes: number[] = [];
    const flushCalls: string[] = [];
    const exited = Promise.withResolvers<void>();
    let stopCalled = false;

    try {
      proc.on = ((event: string, handler: (...args: unknown[]) => void,) => {
        handlers.set(event, handler,);
        return process;
      }) as typeof process.on;

      proc.exit = ((code?: number,) => {
        exitCodes.push(code ?? 0,);
        exited.resolve();
      }) as typeof process.exit;

      registerShutdownHandlers({
        domainConfigWatcher: undefined,
        backgroundServices: { stop: () => {}, },
        serverManager: {
          // Never resolves: proves the global bound forces the exit.
          stopAll: () => {
            stopCalled = true;
            return new Promise<void>(() => {},);
          },
          killAllSync: () => {},
        },
        stdioProxy: undefined,
        httpServer: { stop: () => {}, },
        httpsServer: undefined,
        logger: {
          flush: () => {
            flushCalls.push("logger-flush",);
            return Promise.resolve();
          },
          fatal: () => {},
        } as never,
      }, { installCrashHandlers: false, shutdownTimeoutMs: 20, },);

      const sigterm = handlers.get("SIGTERM",);
      expect(sigterm,).toBeDefined();
      sigterm?.();
      await exited.promise;

      expect(stopCalled,).toBe(true,);
      expect(exitCodes,).toEqual([1,],);
      expect(flushCalls.length,).toBeGreaterThanOrEqual(1,);
    } finally {
      exited.resolve();
      proc.on = originalOn;
      proc.exit = originalExit;
    }
  });
});
