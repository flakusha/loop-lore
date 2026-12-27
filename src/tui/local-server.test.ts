// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded TUI autostart: injected ensure, spawn-once, timeout and late stop.
 * No real spawn, no network, no global fetch stub.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { createLogger, } from "../logger";
import { API_BASE, setApiBase, } from "./chat/api";
import {
  LOCAL_SERVER_STARTING,
  type LocalServerHandle,
  requestLocalServerStop,
  resetLocalServer,
  startLocalServer,
  whenServerReady,
} from "./local-server";

createLogger({ level: "error", },);
const originalBase = API_BASE;

/** Owned handle plus a stop counter, so late-stop is observable. */
function handleAt(apiBase: string,): { handle: LocalServerHandle; calls: { stops: number } } {
  const calls = { stops: 0, };
  return {
    calls,
    handle: {
      apiBase,
      stop: async (): Promise<void> => {
        calls.stops += 1;
      },
    },
  };
}

beforeEach(() => {
  // A sibling file in a shared-registry run (plain `bun test`, no --isolate)
  // can leave a bare boot cached in the module singleton; dropping it here
  // keeps the first test from joining a foreign boot and settling skipped.
  resetLocalServer();
},);

afterEach(() => {
  resetLocalServer();
  setApiBase(originalBase,);
},);

describe("TUI local-server boot", () => {
  it("paints a bounded starting state and swaps the live API base", async () => {
    const { handle, } = handleAt("http://127.0.0.1:4111",);
    expect(LOCAL_SERVER_STARTING.length,).toBeLessThanOrEqual(80,);

    const result = await startLocalServer({ ensure: async () => handle, },);
    expect(result.state,).toBe("ready",);
    expect(await whenServerReady(),).toBe(result,);

    setApiBase(result.handle!.apiBase,);
    expect(API_BASE,).toBe("http://127.0.0.1:4111",);
  });

  it("spawns only once across callers", async () => {
    const { handle, } = handleAt("http://127.0.0.1:4112",);
    let firstCalls = 0;
    let secondCalls = 0;
    const first = startLocalServer({
      ensure: async () => {
        firstCalls += 1;
        return handle;
      },
    },);

    const second = startLocalServer({
      ensure: async () => {
        secondCalls += 1;
        return handle;
      },
    },);

    expect(second,).toBe(first,);
    await first;
    expect(firstCalls,).toBe(1,);
    expect(secondCalls,).toBe(0,);
    requestLocalServerStop();
  });

  it("degrades on timeout and stops a handle that arrives late", async () => {
    const gate = Promise.withResolvers<LocalServerHandle>();
    const result = await startLocalServer({ ensure: () => gate.promise, timeoutMs: 5, },);
    expect(result.state,).toBe("unavailable",);

    const late = handleAt("http://127.0.0.1:4113",);
    gate.resolve(late.handle,);
    const tick = Promise.withResolvers<void>();
    setTimeout(tick.resolve, 10,);
    await tick.promise;
    expect(late.calls.stops,).toBe(1,);
  });

  it("maps rejection and skip without unhandled promises", async () => {
    const rejected = await startLocalServer({
      ensure: async () => {
        throw new Error("boom",);
      },
    },);

    expect(rejected.state,).toBe("unavailable",);

    resetLocalServer();
    const skipped = await startLocalServer({ ensure: async () => undefined, },);
    expect(skipped.state,).toBe("skipped",);
    requestLocalServerStop();
  });
});
