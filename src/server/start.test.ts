// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/server/start.test.ts — Server bootstrap (start.ts).
//
// start() pulls in ~28 modules and calls Bun.serve() directly. The "bun"
// module cannot be mocked (mock.module("bun") is a no-op in Bun), so this
// suite mocks every OTHER dependency and lets the real HTTP server run on a
// free port. The server is verified with a real HTTP request.

import { serve, } from "bun";
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { Kysely, } from "kysely";
import * as realCrypto from "../crypto";
import type { DB, } from "../db/schema";
import { clearSafeMode, enterSafeMode, } from "../integrity/state";
import { getJobJournal, setJobJournal, } from "../services/job-journal";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import type { ResponsePolicy, } from "./response-policy";
import type { RestartContext, } from "./restart-recovery";

// ── Mutable config ───────────────────────────────────────────

let currentConfig: Record<string, unknown> = {
  logging: { dbEnabled: false, },
  ageGate: {},
  nsfw: {},
  encryption: {},
  generation: { providers: { sd: [], }, },
  server: { port: 0, host: "127.0.0.1", tls: undefined, },
  docs: {},
  seeding: {},
  auth: { required: false, },
};

const processOnCalls: [string, (...args: unknown[]) => void,][] = [];

// Gate for the plugin loader: a test can hold `loadAllPlugins` open to observe
// the boot window (traffic must stay gated until the plugins are loaded).
let pluginGate: Promise<void> | undefined;
let bindHostGate: Promise<void> | undefined;
let catalogGate: Promise<void> | undefined;
let rankingGate: Promise<void> | undefined;
let tlsProvisionFailure: Error | null = null;

// Per-test owned seams for the boot capability assertion (set/restored in the test).
let bootDb: Kysely<DB> | undefined;
let bootScanProvider = "boot-scan-test-provider";
let bootScanCalls: (Kysely<DB> | undefined)[] = [];
let bootRegisteredProviders: string[] = [];
let bootStoredProvider: string | undefined;
let bootWarnings: { message: string; meta: Record<string, unknown> }[] = [];
// Contexts the mocked recovery registry received during boot (per-test reset).
let recoveryContexts: RestartContext[] = [];
// Order of recovery/scheduler boot steps (per-test reset).
let bootOrder: string[] = [];

// Real seams captured BEFORE the module mocks below replace their specifiers.
const { createSqliteDialect, } = await import("../db/index");
const { runMigrations: realRunMigrations, getMigrationFiles: realGetMigrationFiles, } = await import("../db/migrate");
const { upsertModelCapabilities, } = await import("../admin/model-capabilities");
const { createLogger, } = await import("../logger");
const realHandler = await import("./handler");
const realStaticFiles = await import("./static-files");
const realGradingCatalog = await import("../models/grading-characteristics-catalog");
const realRankingOverrides = await import("../models/ranking-overrides");

// ── Module mocks (everything except "bun") ──────────────────

if (ISOLATED) {
  const fakeLogger = {
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: (message: string | Record<string, unknown>, meta?: Record<string, unknown>,) => {
      bootWarnings.push({ message: String(message,), meta: meta ?? {}, },);
    },
    error: () => {},
    fatal: () => {},
    child: () => fakeLogger,
    addTransport: () => {},
    setBindings: () => {},
    flush: async () => {},
  };

  const fakeDb = {};
  const fakeApp = {};
  const fakeHandler = (request: Request,) =>
    new URL(request.url,).pathname === "/health/ready"
      ? new Response("booting", { status: 503, },)
      : new Response("ok",);

  // `config/hot-apply-consumers` reaches this module too and calls
  // `ageGateConfig.update()` when an `ageGate.*` hot path changes, so the
  // stub has to expose the store as well as `initAgeGate` — a mock that only
  // stubs `initAgeGate` breaks module linking for every importer.
  mock.module("../age-gate/controller", () => ({
    ageGateConfig: { update: () => {}, },
    initAgeGate: () => {},
    // start() calls this on boot; importers link it under --isolate too.
    applyStoredAgeGateConfig: async () => {},
    updateRuntimeAgeGateConfig: () => {},
    updateRuntimeAgeGateFileConfig: () => {},
  }),);

  mock.module("../config/cert", () => ({
    ensureTlsCerts: () => {
      if (tlsProvisionFailure) {
        throw tlsProvisionFailure;
      }

      return null;
    },
  }),);

  mock.module("../config/load", () => ({ loadConfig: () => currentConfig, }),);
  mock.module("../cron", () => ({
    getScheduler: () => ({ stop: () => {}, }),
    defaultJobs: () => [],
    runCronCatchUp: async () => {
      bootOrder.push("cron-catch-up",);
      return { ran: [], skipped: [], failed: [], };
    },
    startAppScheduler: () => {
      bootOrder.push("scheduler-start",);
      return { stop: () => {}, };
    },
  }),);

  // Spread the real barrel: mock.module persists for the whole serial run,
  // and a single-export object leaves every other importer of the barrel
  // unlinked (SyntaxError: export not found).
  mock.module(
    "../crypto",
    () => ({
      ...realCrypto,
      initAnonymousMode: () => {},
      initSmk: async () => {},
      encryptMessageContent: async () => {
        throw new Error("not stubbed",);
      },
      decryptMessageContent: async () => {
        throw new Error("not stubbed",);
      },
      getSmk: () => null,
      isEncryptionEnabled: () => false,
    }),
  );

  mock.module("../db/index", () => ({
    getDatabase: () => bootDb ?? fakeDb,
    getSqliteDatabase: () => null,
    createSqliteDialect,
  }),);

  // Real migrations for the owned boot DB: the scan must not run before
  // model_capabilities exists. Other tests keep the fixed fake DB stub.
  mock.module("../db/migrate", () => ({
    getMigrationFiles: realGetMigrationFiles,
    runDataMigrations: async () => {},
    runMigrations: async (db: Kysely<DB>,) => {
      if (db === bootDb) { await realRunMigrations(db,); }
    },
  }),);

  mock.module("../db/seed", () => ({ seedDefaultActors: async () => {}, }),);
  recoveryContexts = [];
  mock.module("./restart-recovery", () => ({
    createBootReconcilers: () => [],
    runRestartRecovery: async (context: RestartContext,) => {
      bootOrder.push("recovery-start",);
      recoveryContexts.push(context,);
      await Promise.resolve();
      bootOrder.push("recovery-end",);
      return {};
    },
  }),);

  mock.module("../elysia-app", () => ({ createApp: () => fakeApp, }),);
  mock.module("../generation", () => ({ initializeProviders: () => {}, }),);
  mock.module("../generation/hooks", () => ({ initDefaultHooks: () => {}, }),);

  // Catalog + ranking reads are independent post-migration queries; gates let
  // the boot test prove both start before either completes.
  mock.module("../models/grading-characteristics-catalog", () => ({
    ...realGradingCatalog,
    loadCharacteristicsCatalog: async () => {
      if (catalogGate) {
        bootOrder.push("catalog-start",);
        await catalogGate;
        bootOrder.push("catalog-end",);
      }

      return [];
    },
  }),);

  mock.module("../models/ranking-overrides", () => ({
    ...realRankingOverrides,
    loadRankingOverrides: async () => {
      if (rankingGate) {
        bootOrder.push("ranking-start",);
        await rankingGate;
        bootOrder.push("ranking-end",);
      }

      return realRankingOverrides.EMPTY_RANKING_OVERRIDES;
    },
  }),);

  mock.module("../logger", () => ({
    createLogger: () => fakeLogger,
    getLogger: () => fakeLogger,
    // 60+ modules import getChildLogger (several in this graph — assets,
    // guard pipeline, generation). A mock without it breaks module linking
    // for every importer under --isolate (SyntaxError: export not found).
    getChildLogger: () => fakeLogger,
    setGlobalLogger: () => {},
  }),);

  // `config/hot-apply-consumers` imports the file-layer writer too, so the
  // mock has to expose it — a mock that only stubs the override writer
  // breaks module linking for every importer.
  mock.module("../nsfw/runtime-config", () => ({
    applyStoredNsfwConfig: async () => {},
    initNsfwRuntimeConfig: () => {},
    updateRuntimeNsfwConfig: () => {},
    updateRuntimeNsfwFileConfig: () => {},
  }),);

  mock.module("../integrations/harness/admin-settings", () => ({
    applyStoredHarnessSettings: async () => {},
    initHarnessAdminSettings: () => {},
    // Transcript settings holder (file-layer config): start imports the init hook.
    initHarnessTranscriptsSettings: () => {},
    // isolation-gate imports these too — a partial mock breaks module
    // linking for every importer; keep them on the file-config fallback.
    isHarnessAdminSettingsSeeded: () => false,
    isHarnessProfileDraft: () => false,
    getHarnessAdminSettings: () => ({ enabled: false, profiles: [], }),
    getHarnessAdminFileConfig: () => ({ enabled: false, profiles: [], }),
    // Free-tier ToS ack surface (landed after this suite): importers link it
    // under --isolate, so the mock has to expose it too.
    getFreeTierTosAcks: () => ({}),
    readFreeTierTosAck: () => null,
    saveFreeTierTosAck: async () => {},
    // Re-exported from admin-settings-validation: dispatch, the isolation gate
    // and profile CRUD import these names through the store module.
    FILE_COMMAND_REFUSAL_CODE: "file_command_required",
    fileCommandRequiredMessage: (name: string,) => `harness.acp.profiles["${name}"]: file_command_required`,
    CredentialInDbSettingsError: class extends Error {},
    assertNoCredentialMaterial: () => {},
  }),);

  mock.module("../plugins", () => ({
    loadAllPlugins: async () => {
      if (pluginGate) { await pluginGate; }
    },
    unloadAllPlugins: async () => {},
  }),);

  // Design B stdio shim: the listener graph (serve → MCP/ACP mains → facade
  // registry) is the slice's own surface with its own suite — a stub here
  // keeps this boot suite on the HTTP path it owns.
  mock.module("../integrations/inbound/stdio-proxy-listener", () => ({
    getActiveStdioProxyListener: () => undefined,
    maybeStartStdioProxyListener: async () => undefined,
  }),);

  mock.module("../seeding", () => ({
    applyEnvironmentOverrides: (cfg: unknown,) => cfg,
    seedConfiguredContent: async () => {},
    seedConfiguredUsers: async () => {},
    seedHarnessModelCapabilities: async () => 0,
  }),);

  mock.module("../services/server-external-manager", () => ({
    ServerExternalManager: class {
      constructor(..._args: unknown[]) {}
      startLivenessProbes() {}
      killAllSync() {}
      async stopAll() {}
    },
  }),);

  mock.module("./boot-seed", () => ({ seedDynamicContent: async () => {}, }),);
  mock.module(
    "./handler",
    () => ({
      ...realHandler,
      // Intercept only the terminal-upgrade branch (delegated to the real
      // handler so safe-mode refusal is exercised); everything else keeps
      // the fakeHandler replies this suite is built around.
      createRequestHandler: (...args: Parameters<typeof realHandler.createRequestHandler>) => {
        const policy = args[4];
        const terminal = args[5];
        const fallbackPolicy: ResponsePolicy = {
          apply: async (_request, response,) => response,
          handshakeHeaders: () => new Headers(),
          log: () => {},
        };

        return async (
          request: Request,
          server?: Parameters<ReturnType<typeof realHandler.createRequestHandler>>[1],
        ) => {
          if (terminal && server && terminal.isUpgrade(request,)) {
            return realHandler.handleTerminalUpgradeRequest(
              request,
              server,
              terminal.gateway,
              policy ?? fallbackPolicy,
            );
          }

          return fakeHandler(request,);
        };
      },
      handleApiRequest: fakeHandler,
    }),
  );

  mock.module("./init-asset-compression", () => ({
    frontendBundlePresent: () => true,
    initAssetCompression: async () => {},
  }),);

  mock.module("../integrity/boot", () => ({
    checkBootIntegrityGate: () => null,
    clearBootSentinel: () => {},
    markBootRunning: () => {},
    runBootIntegrityGate: () => null,
  }),);

  mock.module("./init-background-services", () => ({
    initBackgroundServices: async () => ({ stop: () => {}, }),
  }),);

  // Spread the real module: static-routes imports buildCacheControl from it.
  mock.module("./static-files", () => ({
    ...realStaticFiles,
    createNonApiHandler: () => fakeHandler,
  }),);

  mock.module("./bind-host", () => ({
    resolveBindHost: async ({ host, }: { host: string },) => {
      if (bindHostGate) {
        bootOrder.push("bind-resolve-start",);
        await bindHostGate;
        bootOrder.push("bind-resolve-end",);
      }

      const trimmed = host.trim();
      return trimmed === "localhost" ? "127.0.0.1" : trimmed;
    },
  }),);

  // Dynamic imports inside start()
  mock.module("../services/sd-discovery", () => ({
    discoverBackends: async () => [],
    backendToConfig: () => ({}),
  }),);

  // Provider discovery is stubbed; the capability write is the real upsert so
  // a missing db argument (old boot wiring) leaves no rows and fails the test.
  mock.module("../admin/provider-health", () => ({
    getHealthCache: () => [],
    hasLlmCapableModel: () => false,
    scanAllProviders: async (db?: Kysely<DB>,) => {
      bootScanCalls.push(db,);
      if (db === bootDb && db) {
        await upsertModelCapabilities(db, bootScanProvider, [
          { id: "boot-scan-model", contextWindow: 4096, toolCalling: true, },
        ],);
      }

      // Boot scans providers once; stored instances no longer materialize, so
      // there is no second scan to report unreachable stored providers.
      return [];
    },
    // The provider registry imports this alongside scanAllProviders; a
    // partial mock breaks module linking for every importer under --isolate.
    getUnhealthyProviders: () => [],
  }),);

  // Only seedDefaults is CALLED here (dynamic import in start()), but the
  // graph statically links getConfigValue too — a mock without it breaks
  // module linking for every importer under --isolate.
  mock.module(
    "../admin/config",
    () => ({ seedDefaults: async () => {}, getConfigValue: async () => undefined, setConfig: async () => true, }),
  );

  // The boot path no longer materializes stored provider instances
  // (warn-and-skip). The store drags in the provider registry and the crypto
  // barrel behind it, so it stays mocked like the sibling dynamic imports —
  // the real module has its own suite. The seam below only records what a
  // materialize call WOULD register, which boot never triggers now.
  mock.module("../generation/providers/server-provider-store", () => ({
    materializeServerProviders: async () => {
      if (bootStoredProvider) { bootRegisteredProviders.push(bootStoredProvider,); }
      return [];
    },
  }),);

  mock.module("../logger/transports/db", () => ({ DBTransport: class {}, }),);
  mock.module("../config/hot-reload", () => ({
    watchDomainConfigs: () => ({ close() {}, __close() {}, }),
    stopWatchingDomainConfigs: () => {},
  }),);
}

const { start, } = await import("./start");

// ── Free-port helper ────────────────────────────────────────

function findFreePort(): number {
  const server = serve({ port: 0, fetch: () => new Response("",), },);
  const port = server.port;
  server.stop(true,);
  return port!;
}

async function fetchWithRetry(url: string, retries = 20,): Promise<Response> {
  for (let i = 0; i < retries; i++) {
    try {
      return await fetch(url,);
    } catch {
      await new Promise((resolve,) => setTimeout(resolve, 50,));
    }
  }

  throw new Error(`server did not start at ${url}`,);
}

/** Wait until `condition` holds — the shutdown path runs several async steps. */
async function waitFor(condition: () => boolean,): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (condition()) { return; }
    await new Promise((resolve,) => setTimeout(resolve, 10,));
  }

  throw new Error("condition not met",);
}

// ── process.on capture ───────────────────────────────────────

const originalOn = process.on.bind(process,);

beforeEach(() => {
  processOnCalls.length = 0;
  process.on = ((event: string, handler: (...args: unknown[]) => void,) => {
    processOnCalls.push([event, handler,],);
    return process;
  }) as typeof process.on;
},);

afterEach(() => {
  process.on = originalOn;
  bindHostGate = undefined;
  catalogGate = undefined;
  rankingGate = undefined;
  tlsProvisionFailure = null;
},);

// ── Tests ────────────────────────────────────────────────────

describeOrSkip("start", () => {
  test("starts the HTTP server and serves requests", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    await start();
    const res = await fetchWithRetry(`http://127.0.0.1:${port}/`,);
    expect(await res.text(),).toBe("ok",);
  });

  test("safe mode refuses the terminal websocket upgrade", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    await start();
    enterSafeMode("test",);
    try {
      const res = await fetchWithRetry(`http://127.0.0.1:${port}/api/v1/terminal`,);
      expect(res.status,).toBe(503,);
    } finally {
      clearSafeMode();
    }
  });

  test("wires the durable job journal for the process", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    try {
      await start();
      expect(typeof getJobJournal()!.put,).toBe("function",);
      expect(typeof getJobJournal()!.flush,).toBe("function",);
    } finally {
      setJobJournal(undefined,);
    }
  });

  test("completes restart recovery before starting the app scheduler", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    bootOrder = [];
    await start();
    expect(bootOrder,).toEqual(["recovery-start", "recovery-end", "cron-catch-up", "scheduler-start",],);
  });

  test("resolves the bind address while boot work is still running", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "localhost", tls: undefined, }, };
    let release: () => void = () => {};
    bindHostGate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    bootOrder = [];
    const started = start();
    try {
      await waitFor(() => bootOrder.includes("recovery-end",));
      const bindStart = bootOrder.indexOf("bind-resolve-start",);
      expect(bindStart,).toBeGreaterThanOrEqual(0,);
      expect(bindStart,).toBeLessThan(bootOrder.indexOf("recovery-end",),);
      expect(bootOrder,).not.toContain("bind-resolve-end",);
    } finally {
      release();
      bindHostGate = undefined;
      await started.catch(() => {},);
    }

    const res = await fetchWithRetry(`http://127.0.0.1:${port}/`,);
    expect(await res.text(),).toBe("ok",);
  });

  test("loads characteristics and ranking overrides concurrently", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    let releaseCatalog: () => void = () => {};
    let releaseRanking: () => void = () => {};
    catalogGate = new Promise<void>((resolve,) => {
      releaseCatalog = resolve;
    },);

    rankingGate = new Promise<void>((resolve,) => {
      releaseRanking = resolve;
    },);

    bootOrder = [];
    const started = start();
    try {
      await waitFor(() => bootOrder.includes("ranking-start",));
      expect(bootOrder,).toContain("catalog-start",);
      expect(bootOrder,).not.toContain("catalog-end",);
      expect(bootOrder,).not.toContain("ranking-end",);
    } finally {
      releaseCatalog();
      releaseRanking();
      catalogGate = undefined;
      rankingGate = undefined;
      await started.catch(() => {},);
    }

    const res = await fetchWithRetry(`http://127.0.0.1:${port}/`,);
    expect(await res.text(),).toBe("ok",);
  });

  test("shutdown flushes the durable job journal before process exit", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    await start();

    const order: string[] = [];
    setJobJournal({
      put: () => {},
      release: () => {},
      flush: async () => {
        order.push("flush",);
      },
    },);

    const exitCodes: number[] = [];
    const originalExit = process.exit;
    const stubExit = (code?: number,): void => {
      order.push("exit",);
      exitCodes.push(code ?? 0,);
    };

    process.exit = stubExit as unknown as typeof process.exit;

    try {
      const terminate = processOnCalls.find(([event,],) => event === "SIGTERM");
      expect(terminate,).toBeDefined();
      terminate?.[1]();
      await waitFor(() => exitCodes.length > 0);
      expect(order,).toEqual(["flush", "exit",],);
      expect(exitCodes.at(-1,),).toBe(0,);
    } finally {
      process.exit = originalExit;
      setJobJournal(undefined,);
    }
  });

  test("registers graceful-shutdown process handlers", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    await start();
    const events = processOnCalls.map(([event,],) => event);
    expect(events,).toContain("SIGTERM",);
    expect(events,).toContain("SIGINT",);
    expect(events,).toContain("exit",);
    expect(events,).toContain("uncaughtException",);
    expect(events,).toContain("unhandledRejection",);
  });

  test("LOOP_LORE_WATCHDOG=1 skips crash handlers but keeps signal exits", async () => {
    const previous = process.env.LOOP_LORE_WATCHDOG;
    process.env.LOOP_LORE_WATCHDOG = "1";
    try {
      const port = findFreePort();
      currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
      await start();
      const events = processOnCalls.map(([event,],) => event);
      expect(events,).toContain("SIGTERM",);
      expect(events,).toContain("SIGINT",);
      expect(events,).not.toContain("uncaughtException",);
      expect(events,).not.toContain("unhandledRejection",);
    } finally {
      if (previous === undefined) {
        delete process.env.LOOP_LORE_WATCHDOG;
      } else {
        process.env.LOOP_LORE_WATCHDOG = previous;
      }
    }
  });

  test("gates traffic with 503 until the plugins are loaded", async () => {
    const port = findFreePort();
    currentConfig = {
      ...currentConfig,
      server: { port, host: "127.0.0.1", tls: undefined, },
      observability: { ...(currentConfig.observability ?? {}), health: { liveness: false, readiness: true, }, },
    };

    let release: () => void = () => {};
    pluginGate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    const started = start();
    try {
      // The listener is up but the boot work is not done → traffic is refused.
      const booting = await fetchWithRetry(`http://127.0.0.1:${port}/`,);
      expect(booting.status,).toBe(503,);
      expect(await booting.text(),).toBe("Server is starting",);

      // The readiness probe bypasses the gate and reaches the probe handler
      // while boot is still running (a 503 with the probe's own body).
      const probe = await fetchWithRetry(`http://127.0.0.1:${port}/health/ready`,);
      expect(probe.status,).toBe(503,);
      expect(await probe.text(),).toBe("booting",);

      release();
      pluginGate = undefined;
      await started;

      const ready = await fetchWithRetry(`http://127.0.0.1:${port}/`,);
      expect(ready.status,).toBe(200,);
      expect(await ready.text(),).toBe("ok",);
    } finally {
      pluginGate = undefined;
      release();
      await started.catch(() => {},);
    }
  });

  test("fails closed when the configured TLS certs cannot be provisioned", async () => {
    const port = findFreePort();
    currentConfig = {
      ...currentConfig,
      server: {
        port,
        host: "127.0.0.1",
        tls: { key: "/tmp/loop-lore/start-test/key.pem", cert: "/tmp/loop-lore/start-test/cert.pem", },
      },
    };

    await expect(start(),).rejects.toThrow(/TLS certificates could not be provisioned/,);
  });

  test("propagates the classified OpenSSL error and opens no listener", async () => {
    const port = findFreePort();
    const message =
      "TLS certificate generation failed. OpenSSL is not installed (tried: openssl). Install OpenSSL or configure certs manually.";

    tlsProvisionFailure = new Error(message,);
    currentConfig = {
      ...currentConfig,
      server: {
        port,
        host: "127.0.0.1",
        tls: { key: "/tmp/loop-lore/start-test/key.pem", cert: "/tmp/loop-lore/start-test/cert.pem", },
      },
    };

    try {
      await expect(start(),).rejects.toThrow(message,);
      // A successful bind proves start() left no plaintext listener behind.
      const probe = serve({ port, fetch: () => new Response("",), },);
      probe.stop(true,);
    } finally {
      tlsProvisionFailure = null;
    }
  });

  test("exits non-zero on a crash-path shutdown and zero on a signal shutdown", async () => {
    const port = findFreePort();
    currentConfig = { ...currentConfig, server: { port, host: "127.0.0.1", tls: undefined, }, };
    await start();

    const exitCodes: number[] = [];
    const originalExit = process.exit;
    const stubExit = (code?: number,): void => {
      exitCodes.push(code ?? 0,);
    };

    process.exit = stubExit as unknown as typeof process.exit;

    try {
      const crash = processOnCalls.find(([event,],) => event === "uncaughtException");
      expect(crash,).toBeDefined();
      crash?.[1](new Error("boom",),);
      await waitFor(() => exitCodes.length > 0);
      expect(exitCodes.at(-1,),).toBe(1,);

      const terminate = processOnCalls.find(([event,],) => event === "SIGTERM");
      expect(terminate,).toBeDefined();
      terminate?.[1]();
      await waitFor(() => exitCodes.length > 1);
      expect(exitCodes.at(-1,),).toBe(0,);
    } finally {
      process.exit = originalExit;
    }
  });

  test("boot scan persists capability rows through the server database", async () => {
    // Owned: in-memory DB destroyed in finally; unique provider id; port 0
    // listener; module-level config/db seams restored in finally. No fixed
    // ports, paths, or global fetch stubs; process.on is restored by afterEach.
    const sqlite = new Database(":memory:",);
    const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
    const provider = `boot-scan-${crypto.randomUUID()}`;
    const previousConfig = currentConfig;
    // Real migrations and the real upsert log through the real logger singleton.
    try {
      createLogger({ level: "error", },);
    } catch { /* already initialized */ }

    bootDb = db;
    bootScanProvider = provider;
    recoveryContexts.length = 0;
    currentConfig = { ...previousConfig, server: { port: 0, host: "127.0.0.1", tls: undefined, }, };
    try {
      await start();
      const rows = await db.selectFrom("model_capabilities",)
        .where("provider_id", "=", provider,)
        .selectAll()
        .execute();

      expect(rows.length,).toBe(1,);
      expect(rows[0]!.model_id,).toBe("boot-scan-model",);
      // Recovery ran once, awaited, with the boot database, before the first
      // request was answered (the listener answers 503 until boot completes).
      expect(recoveryContexts.length,).toBe(1,);
      expect(recoveryContexts[0]?.database,).toBe(db,);
    } finally {
      bootDb = undefined;
      bootScanProvider = "boot-scan-test-provider";
      currentConfig = previousConfig;
      await db.destroy();
      sqlite.close();
    }
  });

  test("boot scans providers once without a duplicate rescan", async () => {
    // Owned: in-memory DB destroyed in finally; unique provider id; ephemeral
    // port; config/db/warning seams restored in finally. No mock.module or
    // blanket clears; process.on is restored by afterEach.
    // Boot scans once after migrations and never materializes stored providers
    // (warn-and-skip), so no second scan runs.
    const sqlite = new Database(":memory:",);
    const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
    const storedProvider = `stored-scan-${crypto.randomUUID()}`;
    const previousConfig = currentConfig;
    try {
      createLogger({ level: "error", },);
    } catch { /* already initialized */ }

    bootDb = db;
    bootStoredProvider = storedProvider;
    bootScanCalls = [];
    bootRegisteredProviders = [];
    bootWarnings = [];
    currentConfig = { ...previousConfig, server: { port: 0, host: "127.0.0.1", tls: undefined, }, };
    try {
      await start();

      expect(bootScanCalls.length,).toBe(1,);
      expect(bootScanCalls[0],).toBe(db,);
      expect(bootRegisteredProviders,).toEqual([],);

      const warnings = bootWarnings.filter((w,) => w.message === "providers unreachable on startup");
      expect(warnings.length,).toBe(0,);
    } finally {
      bootDb = undefined;
      bootStoredProvider = undefined;
      bootScanCalls = [];
      bootRegisteredProviders = [];
      bootWarnings = [];
      currentConfig = previousConfig;
      await db.destroy();
      sqlite.close();
    }
  });
},);
