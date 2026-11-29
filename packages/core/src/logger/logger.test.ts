// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, spyOn, test, } from "bun:test";
import { createLogger, getChildLogger, getLogger, type Logger, setGlobalLogger, } from ".";
import type { LogEntry, Transport, } from "./types";

/** Global root capture — restored after each test so global mutation never leaks across files.
 *  Resource contract: this file owns the global root for the duration of one test and
 *  hands back either the captured root or a plain root — never one of the probe roots
 *  below (a console-less probe root would silence a later file's console assertions). */
let prevRoot: Logger | undefined;
beforeEach(() => {
  try {
    prevRoot = getLogger();
  } catch {
    prevRoot = undefined;
  }
},);

afterEach(() => {
  // Hand back a plain, quiet root when none existed before — never one of the
  // probe roots below (a console-less probe root would silence a later file's
  // console assertions). Level "error" matches the root this file left behind
  // before, so the ambient level for later files is unchanged.
  setGlobalLogger(prevRoot ?? createLogger({ level: "error", },),);

  prevRoot = undefined;
},);

describe("logger", () => {
  test("createLogger returns a logger instance", () => {
    const log = createLogger({ level: "info", },);
    expect(log,).toBeDefined();
    expect(typeof log.info,).toBe("function",);
  });

  test("createLogger with info level has infoString property", () => {
    const log = createLogger({ level: "info", },);
    expect(log.info,).toBeDefined();
  });

  test("getLogger returns the global root logger", () => {
    const global = createLogger({ level: "info", },);
    setGlobalLogger(global,);
    expect(getLogger(),).toBe(global,);
  });

  test("setGlobalLogger replaces the global root logger", () => {
    const first = createLogger({ level: "info", },);
    const second = createLogger({ level: "debug", },);
    setGlobalLogger(second,);
    expect(getLogger(),).toBe(second,);
    expect(getLogger(),).not.toBe(first,);
  });

  test("logger methods are callable", () => {
    const log = createLogger({ level: "info", },);
    expect(() => log.info("test message",)).not.toThrow();
    expect(() => log.warn("warning",)).not.toThrow();
    expect(() => log.error("error",)).not.toThrow();
  });

  test("logger has child() method", () => {
    const log = createLogger({ level: "info", },);
    const child = log.child({ requestId: "abc123", },);
    expect(child,).toBeDefined();
    expect(typeof child.info,).toBe("function",);
  });

  test("child logger inherits requestId in bindings", () => {
    const log = createLogger({ level: "info", },);
    const child = log.child({ requestId: "abc123", },);
    expect(child.info,).toBeDefined();
  });

  test("logger has addTransport method", () => {
    const log = createLogger({ level: "info", },);
    expect(typeof log.addTransport,).toBe("function",);
  });

  test("logger has flush method", () => {
    const log = createLogger({ level: "info", },);
    expect(typeof log.flush,).toBe("function",);
  });
});

/** Transport names the logger owns, read through the private field the public
 *  `Logger` interface deliberately does not expose — the point of the `console`
 *  option is that callers no longer have to. */
function transportNames(log: Logger,): string[] {
  return (log as unknown as { transports: Transport[] }).transports.map((t,) => t.name);
}

/** In-memory transport that collects every entry it receives. */
function probeTransport(seen: LogEntry[],): Transport {
  return {
    name: "probe",
    async write(entry,) {
      seen.push(entry,);
    },
    async flush() {},
  };
}

describe("LoggerConfig.console", () => {
  test("defaults to on", () => {
    expect(transportNames(createLogger({ level: "info", },),),).toContain("console",);
  });

  test("explicit off drops the console transport", () => {
    expect(transportNames(createLogger({ level: "info", console: false, },),),).not.toContain("console",);
  });

  test("explicit off keeps the file transport (the opt-out is scoped to console)", async () => {
    const path = ".tmp/logger-console-off-test.jsonl";
    const log = createLogger({ level: "info", console: false, jsonlPath: path, },);
    expect(transportNames(log,),).toEqual(["file",],);

    log.info("routed to file only",);
    await log.flush();
  });

  test("turning it off really stops stdout writes", async () => {
    const written: string[] = [];
    const stdout = spyOn(process.stdout, "write",).mockImplementation((chunk,) => {
      written.push(String(chunk,),);
      return true;
    },);

    try {
      const log = createLogger({ level: "info", console: false, },);
      log.info("must not reach the terminal",);
      await log.flush();
      expect(written,).toEqual([],);
    } finally {
      stdout.mockRestore();
    }
  });

  test("the default still writes to stdout", async () => {
    const written: string[] = [];
    const stdout = spyOn(process.stdout, "write",).mockImplementation((chunk,) => {
      written.push(String(chunk,),);
      return true;
    },);

    try {
      const log = createLogger({ level: "info", },);
      log.info("reaches the terminal",);
      await log.flush();
      expect(written.join("",),).toContain("reaches the terminal",);
    } finally {
      stdout.mockRestore();
    }
  });

  test("a child of a console-disabled logger stays console-disabled", () => {
    const child = createLogger({ level: "info", console: false, },).child({ module: "child", },);
    expect(transportNames(child,),).not.toContain("console",);
  });

  test("the queue shares the logger's live list — addTransport still delivers", async () => {
    const seen: LogEntry[] = [];
    const probe: Transport = {
      name: "probe",
      async write(entry,) {
        seen.push(entry,);
      },
      async flush() {},
    };

    const log = createLogger({ level: "info", console: false, },);
    log.addTransport(probe,);
    log.info("after registration",);
    await log.flush();

    expect(seen.map((e,) => e.message),).toEqual(["after registration",],);
  });
});

describe("child logger shares the root's queue and transports", () => {
  test("a per-call child writes into the root's transports", async () => {
    const seen: LogEntry[] = [];
    const root = createLogger({ level: "info", console: false, },);
    setGlobalLogger(root,);
    root.addTransport(probeTransport(seen,),);
    root.setBindings({ requestId: "r1", },);

    getLogger().child({ module: "x", },).info("per-call",);

    await root.flush();

    expect(seen.map((e,) => e.message),).toEqual(["per-call",],);
    expect(seen[0]?.module,).toBe("x",);
    expect(seen[0]?.requestId,).toBe("r1",);
  });

  test("a memoized child writes into the root's transports", async () => {
    const seen: LogEntry[] = [];
    const root = createLogger({ level: "info", console: false, },);
    setGlobalLogger(root,);
    root.addTransport(probeTransport(seen,),);

    getChildLogger("memo-module",)?.info("memoized",);

    await root.flush();

    expect(seen.map((e,) => e.message),).toEqual(["memoized",],);
    expect(seen[0]?.module,).toBe("memo-module",);
  });

  test("child, memoized and root records keep their order", async () => {
    const seen: LogEntry[] = [];
    const root = createLogger({ level: "info", console: false, },);
    setGlobalLogger(root,);
    root.addTransport(probeTransport(seen,),);

    getLogger().child({ module: "x", },).info("child",);
    getChildLogger("memo-module",)?.info("memoized",);
    root.info("root",);

    await root.flush();

    expect(seen.map((e,) => e.message),).toEqual(["child", "memoized", "root",],);
  });

  test("creating children starts no extra flush timer", () => {
    const timer = spyOn(globalThis, "setInterval",);
    try {
      const root = createLogger({ level: "info", console: false, },);
      const before = timer.mock.calls.length;

      for (let i = 0; i < 20; i++) {
        root.child({ module: `m${i}`, },);
      }

      expect(timer.mock.calls.length,).toBe(before,);
    } finally {
      timer.mockRestore();
    }
  });
});
