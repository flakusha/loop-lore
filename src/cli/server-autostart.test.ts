// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Hermetic autostart tests: health probes and child processes are injected,
 * so nothing listens on a socket and no server process is started.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { fileURLToPath, } from "node:url";
import { resetEffectiveServerBindForTests, setEffectiveServerBind, } from "../config/state-dir";
import { getApiBase, } from "../utils/api-base";
import {
  ensureLocalServer,
  LocalServerStartError,
  type LoopbackTls,
  type ProbeTls,
  resetAutostartForTests,
  type ServerChild,
  setAutostartSeamsForTests,
  type SpawnOptions,
} from "./server-autostart";

const BASE = "http://127.0.0.1:4567";
const HTTPS_BASE = "https://127.0.0.1:4567";
const TEST_TLS_KEY = "/tmp/loop-lore-autostart-test/key.pem";
const TEST_TLS_CERT = "/tmp/loop-lore-autostart-test/cert.pem";
const TEST_TLS_PEM = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----";

interface Fake {
  child: ServerChild;
  signals: (NodeJS.Signals | undefined)[];
  spawns: SpawnOptions[];
  probes: string[];
  probeTls: (ProbeTls | undefined)[];
  tlsCalls: string[];
}

/**
 * Minimal child that records kills and fires exit listeners.
 * @param signals - sink for kill signals
 * @param exitOnKill - whether kill emits an exit event
 * @returns the fake child
 */
function fakeChild(
  signals: (NodeJS.Signals | undefined)[],
  exitOnKill = true,
): ServerChild {
  const exits: ((code: number | null, signal?: NodeJS.Signals | null,) => void)[] = [];
  const errors: ((error: Error,) => void)[] = [];
  return {
    pid: 4242,
    once(event, listener,) {
      if (event === "exit") { exits.push(listener as (code: number | null, signal?: NodeJS.Signals | null,) => void,); }
      else {
        errors.push(listener as (error: Error,) => void,);
        errorReady.resolve();
      }

      return this;
    },
    kill(signal,) {
      signals.push(signal,);
      if (exitOnKill) {
        for (const listener of [...exits,]) { listener(0,); }
        exits.length = 0;
      }

      return true;
    },
    // `errors` is retained so injected error listeners stay callable.
    emitError(error: Error,) {
      for (const listener of [...errors,]) { listener(error,); }
    },
    emitExit(code: number | null, signal: NodeJS.Signals | null = null,) {
      for (const listener of [...exits,]) { listener(code, signal,); }
      exits.length = 0;
    },
  } as ServerChild & {
    emitError(error: Error,): void;
    emitExit(code: number | null, signal?: NodeJS.Signals | null,): void;
  };
}

let fake: Fake;
let probe: (url: string, signal: AbortSignal, tls?: ProbeTls,) => Promise<boolean>;
let prepareTls: (apiBase: string,) => LoopbackTls;
let originalBase: string | undefined;
let originalOptOut: string | undefined;
let originalInstance: string | undefined;
let originalPort: string | undefined;
let originalRunMode: string | undefined;
let spawnSignal: PromiseWithResolvers<void>;
let errorReady: PromiseWithResolvers<void>;

beforeEach(() => {
  originalBase = process.env.LOOP_LORE_API_BASE_URL;
  originalOptOut = process.env.LOOP_LORE_NO_AUTOSTART;
  originalInstance = process.env.LOOP_LORE_INSTANCE;
  originalPort = process.env.PORT;
  originalRunMode = process.env.LOOP_LORE_RUN_MODE;
  delete process.env.LOOP_LORE_API_BASE_URL;
  delete process.env.LOOP_LORE_NO_AUTOSTART;
  delete process.env.LOOP_LORE_INSTANCE;
  delete process.env.PORT;
  delete process.env.LOOP_LORE_RUN_MODE;
  resetEffectiveServerBindForTests();
  spawnSignal = Promise.withResolvers<void>();
  errorReady = Promise.withResolvers<void>();

  fake = {
    child: undefined as unknown as ServerChild,
    signals: [],
    spawns: [],
    probes: [],
    probeTls: [],
    tlsCalls: [],
  };

  fake.child = fakeChild(fake.signals,);
  probe = async (url, signal, tls,) => {
    fake.probes.push(url,);
    fake.probeTls.push(tls,);
    expect(signal.aborted,).toBe(false,);
    return false;
  };

  prepareTls = () => ({
    keyPath: TEST_TLS_KEY,
    certPath: TEST_TLS_CERT,
    caPem: TEST_TLS_PEM,
  });

  setAutostartSeamsForTests({
    probe: (url, signal, tls,) => probe(url, signal, tls,),
    spawn: (options,) => {
      fake.spawns.push(options,);
      spawnSignal.resolve();
      return fake.child;
    },
    tls: (apiBase,) => {
      fake.tlsCalls.push(apiBase,);
      return prepareTls(apiBase,);
    },
  },);
},);

afterEach(async () => {
  await resetAutostartForTests();
  if (originalBase === undefined) { delete process.env.LOOP_LORE_API_BASE_URL; }
  else { process.env.LOOP_LORE_API_BASE_URL = originalBase; }

  if (originalOptOut === undefined) { delete process.env.LOOP_LORE_NO_AUTOSTART; }
  else { process.env.LOOP_LORE_NO_AUTOSTART = originalOptOut; }

  if (originalInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
  else { process.env.LOOP_LORE_INSTANCE = originalInstance; }

  if (originalPort === undefined) { delete process.env.PORT; }
  else { process.env.PORT = originalPort; }

  if (originalRunMode === undefined) { delete process.env.LOOP_LORE_RUN_MODE; }
  else { process.env.LOOP_LORE_RUN_MODE = originalRunMode; }

  resetEffectiveServerBindForTests();
},);

describe("getApiBase", () => {
  test("follows the effective bind lazily, with env winning", () => {
    setEffectiveServerBind({ port: 4123, },);
    expect(getApiBase(),).toBe("http://localhost:4123",);

    process.env.LOOP_LORE_API_BASE_URL = "http://remote.example:9000/";
    expect(getApiBase(),).toBe("http://remote.example:9000",);

    delete process.env.LOOP_LORE_API_BASE_URL;
    setEffectiveServerBind(undefined,);
    process.env.PORT = "5123";
    expect(getApiBase(),).toBe("http://localhost:5123",);
    delete process.env.PORT;
  });
});

describe("ensureLocalServer", () => {
  test("reachable server → no spawn", async () => {
    probe = async (url,) => {
      fake.probes.push(url,);
      return true;
    };

    expect(await ensureLocalServer({ apiBase: BASE, },),).toBeUndefined();
    expect(fake.spawns,).toHaveLength(0,);
    expect(fake.probes,).toEqual([`${BASE}/api/health`,],);
  });

  test("unreachable loopback → spawn with derived port/env and poll health", async () => {
    let calls = 0;
    probe = async (url, signal, tls,) => {
      fake.probes.push(url,);
      fake.probeTls.push(tls,);
      expect(signal.aborted,).toBe(false,);
      calls++;
      return calls >= 2;
    };

    const handle = await ensureLocalServer({ apiBase: BASE, },);
    expect(handle?.apiBase,).toBe(BASE,);
    expect(fake.spawns,).toHaveLength(1,);
    expect(fake.spawns[0]?.env,).toEqual({ PORT: "4567", HOST: "127.0.0.1", },);
    expect(fake.spawns[0]?.cwd,).toBe(fileURLToPath(new URL("../..", import.meta.url,),),);
    expect(fake.probes.every((url,) => url === `${BASE}/api/health`),).toBe(true,);
    expect(fake.probes.length,).toBeGreaterThanOrEqual(2,);
    expect(fake.tlsCalls,).toHaveLength(0,);
    expect(fake.probeTls.every((tls,) => tls === undefined),).toBe(true,);
    await handle?.stop();
    expect(fake.signals,).toEqual(["SIGTERM",],);
  });

  test("propagates explicit dev RUN_MODE to spawned http autostart env", async () => {
    const prev = process.env.LOOP_LORE_RUN_MODE;
    process.env.LOOP_LORE_RUN_MODE = "dev";
    let calls = 0;
    probe = async () => {
      calls++;
      return calls >= 2;
    };

    try {
      const handle = await ensureLocalServer({ apiBase: BASE, },);
      expect(fake.spawns[0]?.env,).toMatchObject({ PORT: "4567", HOST: "127.0.0.1", LOOP_LORE_RUN_MODE: "dev", },);
      await handle?.stop();
    } finally {
      if (prev === undefined) { delete process.env.LOOP_LORE_RUN_MODE; }
      else { process.env.LOOP_LORE_RUN_MODE = prev; }
    }
  });

  test("does not inject RUN_MODE when parent is not in dev mode", async () => {
    const prev = process.env.LOOP_LORE_RUN_MODE;
    delete process.env.LOOP_LORE_RUN_MODE;
    let calls = 0;
    probe = async () => {
      calls++;
      return calls >= 2;
    };

    try {
      const handle = await ensureLocalServer({ apiBase: BASE, },);
      expect(fake.spawns[0]?.env,).toEqual({ PORT: "4567", HOST: "127.0.0.1", },);
      await handle?.stop();
    } finally {
      if (prev === undefined) { delete process.env.LOOP_LORE_RUN_MODE; }
      else { process.env.LOOP_LORE_RUN_MODE = prev; }
    }
  });

  test("non-loopback base → no spawn and no probe", async () => {
    expect(await ensureLocalServer({ apiBase: "https://api.example.com", },),).toBeUndefined();
    expect(fake.spawns,).toHaveLength(0,);
    expect(fake.probes,).toHaveLength(0,);
    expect(fake.tlsCalls,).toHaveLength(0,);
  });

  test("opt-out by flag and env → no spawn", async () => {
    expect(await ensureLocalServer({ apiBase: BASE, noAutoStart: true, },),).toBeUndefined();
    process.env.LOOP_LORE_NO_AUTOSTART = "1";
    expect(await ensureLocalServer({ apiBase: BASE, },),).toBeUndefined();
    expect(fake.spawns,).toHaveLength(0,);
    expect(fake.probes,).toHaveLength(0,);
  });

  test("health never arrives → actionable error, child killed, singleton cleared", async () => {
    await expect(
      ensureLocalServer({ apiBase: BASE, timeoutMs: 30, },),
    ).rejects.toThrow(/did not become healthy within 30ms/,);

    expect(fake.signals,).toEqual(["SIGTERM",],);
    expect(await ensureLocalServer({ apiBase: BASE, noAutoStart: true, },),).toBeUndefined();
  });

  test("child fails to spawn → clear error", async () => {
    const pending = ensureLocalServer({ apiBase: BASE, timeoutMs: 100, },);
    await spawnSignal.promise;
    await errorReady.promise;
    const withError = fake.child as ServerChild & { emitError(error: Error,): void };
    withError.emitError(new Error("spawn ENOENT",),);
    await expect(pending,).rejects.toThrow(/spawn ENOENT/,);
  });

  test("concurrent callers share one handle and one child", async () => {
    let calls = 0;
    probe = async () => ++calls >= 2;
    const [first, second,] = await Promise.all([
      ensureLocalServer({ apiBase: BASE, },),
      ensureLocalServer({ apiBase: BASE, },),
    ],);

    expect(first,).toBe(second,);
    expect(fake.spawns,).toHaveLength(1,);
  });

  test("process exit handler kills only the spawned child", async () => {
    let calls = 0;
    probe = async () => ++calls >= 2;
    const before = process.listenerCount("exit",);
    const handle = await ensureLocalServer({ apiBase: BASE, },);
    const listeners = process.listeners("exit",).slice(before,);
    expect(listeners.length,).toBe(1,);
    listeners[0]?.(0,);
    expect(fake.signals,).toEqual(["SIGTERM",],);
    expect(process.listenerCount("exit",),).toBe(before + 1,);
    await handle?.stop();
    expect(process.listenerCount("exit",),).toBe(before,);
  });

  test("child exit by signal keeps 128+signal", async () => {
    for (const [signal, expected,] of [["SIGINT", 130,], ["SIGTERM", 143,],] as const) {
      spawnSignal = Promise.withResolvers<void>();
      fake.child = fakeChild(fake.signals,);
      const pending = ensureLocalServer({ apiBase: BASE, timeoutMs: 5_000, },);
      await spawnSignal.promise;
      const child = fake.child as ServerChild & {
        emitExit(code: number | null, signal?: NodeJS.Signals | null,): void;
      };

      child.emitExit(null, signal,);
      await expect(pending,).rejects.toMatchObject({ exitCode: expected, },);
    }
  });

  test("start error keeps the child exit code", () => {
    const error = new LocalServerStartError("boom", 75,);
    expect(error.name,).toBe("LocalServerStartError",);
    expect(error.exitCode,).toBe(75,);
    expect(error.message,).toBe("boom",);
  });

  test("https loopback → TLS probe with loopback CA and HTTPS spawn env", async () => {
    let calls = 0;
    probe = async (url, signal, tls,) => {
      fake.probes.push(url,);
      fake.probeTls.push(tls,);
      expect(signal.aborted,).toBe(false,);
      calls++;
      return calls >= 2;
    };

    const handle = await ensureLocalServer({ apiBase: HTTPS_BASE, },);
    expect(handle?.apiBase,).toBe(HTTPS_BASE,);
    expect(fake.tlsCalls,).toEqual([HTTPS_BASE,],);
    expect(fake.probes.every((url,) => url === `${HTTPS_BASE}/api/health`),).toBe(true,);
    expect(fake.probeTls.length,).toBeGreaterThanOrEqual(2,);
    expect(
      fake.probeTls.every((tls,) => tls !== undefined && tls.ca.length === 1 && tls.ca[0] === TEST_TLS_PEM),
    ).toBe(true,);

    expect(fake.spawns,).toHaveLength(1,);
    expect(fake.spawns[0]?.env,).toEqual({
      PORT: "0",
      HOST: "127.0.0.1",
      SERVER_HTTPS_PORT: "4567",
      TLS_KEY: TEST_TLS_KEY,
      TLS_CERT: TEST_TLS_CERT,
      LOOP_LORE_INSTANCE: "default",
    },);

    expect(fake.spawns[0]?.env,).not.toHaveProperty("NODE_TLS_REJECT_UNAUTHORIZED",);
    await handle?.stop();
    expect(fake.signals,).toEqual(["SIGTERM",],);
  });

  test("propagates explicit dev RUN_MODE to spawned https autostart env", async () => {
    const prev = process.env.LOOP_LORE_RUN_MODE;
    process.env.LOOP_LORE_RUN_MODE = "dev";
    let calls = 0;
    probe = async () => {
      calls++;
      return calls >= 2;
    };

    try {
      const handle = await ensureLocalServer({ apiBase: HTTPS_BASE, },);
      expect(fake.spawns[0]?.env,).toMatchObject({
        PORT: "0",
        HOST: "127.0.0.1",
        SERVER_HTTPS_PORT: "4567",
        LOOP_LORE_RUN_MODE: "dev",
      },);

      await handle?.stop();
    } finally {
      if (prev === undefined) { delete process.env.LOOP_LORE_RUN_MODE; }
      else { process.env.LOOP_LORE_RUN_MODE = prev; }
    }
  });

  test("https loopback certificate provisioning failure → distinct error, no spawn, singleton cleared", async () => {
    setAutostartSeamsForTests({
      probe: (url, signal, tls,) => probe(url, signal, tls,),
      spawn: (options,) => {
        fake.spawns.push(options,);
        return fake.child;
      },
      tls: () => {
        throw new Error("OpenSSL is not installed",);
      },
    },);

    await expect(
      ensureLocalServer({ apiBase: HTTPS_BASE, },),
    ).rejects.toThrow(
      /TLS certificate error for https:\/\/127\.0\.0\.1:4567.*certificate provisioning failed: OpenSSL is not installed/,
    );

    expect(fake.spawns,).toHaveLength(0,);
    expect(fake.probes,).toHaveLength(0,);

    setAutostartSeamsForTests({
      probe: async (url,) => {
        fake.probes.push(url,);
        return true;
      },
      spawn: (options,) => {
        fake.spawns.push(options,);
        return fake.child;
      },
      tls: () => ({ keyPath: TEST_TLS_KEY, certPath: TEST_TLS_CERT, caPem: TEST_TLS_PEM, }),
    },);

    expect(await ensureLocalServer({ apiBase: HTTPS_BASE, },),).toBeUndefined();
    expect(fake.probes,).toEqual([`${HTTPS_BASE}/api/health`,],);
  });

  test("https loopback certificate mismatch → certificate error, no spawn", async () => {
    probe = async (url, signal, tls,) => {
      fake.probes.push(url,);
      fake.probeTls.push(tls,);
      expect(signal.aborted,).toBe(false,);
      throw new Error("unable to verify the first certificate",);
    };

    await expect(
      ensureLocalServer({ apiBase: HTTPS_BASE, },),
    ).rejects.toThrow(
      /TLS certificate error for https:\/\/127\.0\.0\.1:4567.*certificate verification failed.*unable to verify/,
    );

    expect(fake.spawns,).toHaveLength(0,);
  });

  test("https loopback against plaintext listener → scheme mismatch error, no spawn", async () => {
    probe = async () => {
      throw new Error("TLS wrong version number",);
    };

    await expect(
      ensureLocalServer({ apiBase: HTTPS_BASE, },),
    ).rejects.toThrow(/TLS scheme mismatch for https:\/\/127\.0\.0\.1:4567.*wrong version number/,);

    expect(fake.spawns,).toHaveLength(0,);
  });

  test("http loopback against TLS listener → scheme mismatch error, no spawn", async () => {
    probe = async () => {
      throw new Error("Parse Error: Expected HTTP/",);
    };

    await expect(
      ensureLocalServer({ apiBase: BASE, },),
    ).rejects.toThrow(/TLS scheme mismatch for http:\/\/127\.0\.0\.1:4567.*Expected HTTP/,);

    expect(fake.spawns,).toHaveLength(0,);
  });

  test("https loopback connection failure → spawn and include failure detail on timeout", async () => {
    probe = async (url, signal, tls,) => {
      fake.probes.push(url,);
      fake.probeTls.push(tls,);
      expect(signal.aborted,).toBe(false,);
      throw new Error("connect ECONNREFUSED 127.0.0.1:4567",);
    };

    await expect(
      ensureLocalServer({ apiBase: HTTPS_BASE, timeoutMs: 30, },),
    ).rejects.toThrow(/did not become healthy within 30ms \(last probe failed: connect ECONNREFUSED/,);

    expect(fake.spawns,).toHaveLength(1,);
    expect(fake.signals,).toEqual(["SIGTERM",],);
  });
});
