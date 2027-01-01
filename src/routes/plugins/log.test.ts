// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the shared plugins logger: entries emitted through it carry the
 * `plugins` module binding.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { createLogger, getLogger, type LogEntry, type Logger, setGlobalLogger, } from "../../logger";
import { log, } from "./log";

/** Previous global root, so the mutation never leaks past this file. */
let previousRoot: Logger | undefined;

afterEach(() => {
  setGlobalLogger(previousRoot ?? createLogger({ level: "error", },),);
  previousRoot = undefined;
},);

describe("log", () => {
  test("binds the plugins module on every entry it emits", async () => {
    try {
      previousRoot = getLogger();
    } catch {
      previousRoot = undefined;
    }

    const entries: LogEntry[] = [];
    const root = createLogger({ level: "info", console: false, },);
    setGlobalLogger(root,);
    root.addTransport({
      name: "capture",
      write: async (entry: LogEntry,) => {
        entries.push(entry,);
      },
      flush: async () => {},
    },);

    log().info("hello",);
    await root.flush();

    expect(entries.length,).toBe(1,);
    expect(entries[0]?.module,).toBe("plugins",);
  });
});
