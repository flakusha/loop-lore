// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CLI-level autostart wiring: child spawn and network are mocked out, and
 * `main()` takes argv directly, so dispatch is checked without side effects.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test, } from "bun:test";
import { resetEffectiveServerBindForTests, } from "../src/config/state-dir";

interface Seen {
  kind: "autostart" | "tui" | "whoami";
  noAutoStart?: boolean;
}
const seen: Seen[] = [];

mock.module("../src/cli/server-autostart", () => ({
  ensureLocalServer: async (options: { noAutoStart?: boolean } = {},) => {
    seen.push({ kind: "autostart", noAutoStart: options.noAutoStart ?? false, },);
    return undefined;
  },
}),);

mock.module("../src/tui/app", () => ({
  createTUIApp: () => {
    seen.push({ kind: "tui", },);
    return {};
  },
}),);

mock.module("../src/cli/login", () => ({
  login: async () => ({ ok: true, data: {}, }),
  logout: async () => ({ ok: true, data: true, }),
  promptPassword: async () => "",
  whoami: async () => {
    seen.push({ kind: "whoami", },);
    return { ok: true, data: {}, };
  },
}),);

mock.module("../src/services/backends", () => ({
  preflight: async () => [{ id: "sqlite", status: "builtin", },],
}),);
// Loaded after the mocks above so the CLI sees injected seams, not real IO.

const { main, } = await import("./lolo");

class CliExit extends Error {
  constructor(readonly code: number | undefined,) {
    super("process.exit",);
  }
}

let exitSpy: { mockRestore(): void } | undefined;

beforeEach(() => {
  seen.length = 0;
  exitSpy = spyOn(process, "exit",).mockImplementation(
    ((code?: number,) => {
      throw new CliExit(code,);
    }) as never,
  );
},);

afterEach(() => {
  exitSpy?.mockRestore();
  resetEffectiveServerBindForTests();
},);

/**
 * @param argv - arguments to dispatch
 * @returns the exit code, or undefined when main returned normally
 */
async function run(argv: string[],): Promise<number | undefined> {
  try {
    await main(argv,);
    return undefined;
  } catch (error: unknown) {
    if (error instanceof CliExit) { return error.code; }
    throw error;
  }
}

describe("lolo autostart dispatch", () => {
  test("no subcommand starts the server before the TUI", async () => {
    expect(await run([],),).toBeUndefined();
    expect(seen,).toEqual([
      { kind: "autostart", noAutoStart: false, },
      { kind: "tui", },
    ],);
  });

  test("--no-autostart is forwarded to the TUI boot", async () => {
    expect(await run(["--no-autostart",],),).toBeUndefined();
    expect(seen,).toEqual([
      { kind: "autostart", noAutoStart: true, },
      { kind: "tui", },
    ],);
  });

  test("help and version never start a server", async () => {
    expect(await run(["--help",],),).toBe(0,);
    expect(await run(["--version",],),).toBe(0,);
    expect(seen,).toEqual([],);
  });

  test("uninstall and backends never start a server", async () => {
    process.exitCode = undefined;
    await run(["uninstall",],);
    expect(process.exitCode ?? -1,).toBe(2,);
    process.exitCode = undefined;
    await run(["backends", "--json",],);
    expect(process.exitCode ?? -1,).toBe(0,);
    expect(seen,).toEqual([],);
  });

  test("headless API command starts the server before dispatch", async () => {
    process.exitCode = undefined;
    await run(["whoami",],);
    expect(process.exitCode ?? -1,).toBe(0,);
    expect(seen,).toEqual([
      { kind: "autostart", noAutoStart: false, },
      { kind: "whoami", },
    ],);
  });
});
