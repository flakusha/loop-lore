// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/server/init-background-services.test.ts — Background boot work:
// character-template seeding plus auto-start of external AI servers
// (llama.cpp / llama-swap / sd.cpp). The server manager and logger are
// fakes; the character seed runs against a real in-memory database.

import { afterEach, beforeEach, describe, expect, test, vi, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { setConfig, } from "../admin/config";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import type { Db, } from "../db/index";
import type { DB, } from "../db/schema";
import { getProvider, listProviders, } from "../generation";
import { getAudioProvider, listAudioProviders, unregisterAudioProvider, } from "../generation/audio/types";
import { unregisterProvider, } from "../generation/providers/registry";
import { clearHonkboxCapabilitiesCache, } from "../integrations/honkbox/capabilities";
import { bootLlamaServerRouter, } from "../integrations/llama-server/boot";
import {
  LLAMA_SWAP_AUTOSTART_CONFIG_PATH_KEY,
  LLAMA_SWAP_AUTOSTART_ENABLED_KEY,
  LLAMA_SWAP_AUTOSTART_LISTEN_PORT_KEY,
} from "../llm/llama-swap-effective-config";
import type { Logger, } from "../logger/types";
import {
  getRegexTelemetrySnapshot,
  recordRegexCall,
  resetRegexTelemetry,
  setRegexTelemetryEnabled,
} from "../regex/telemetry";
import type { ServerExternalManager, } from "../services/server-external-manager";
import { createTestDb, } from "../test-utils/create-test-db";
import { initBackgroundServices, } from "./init-background-services";

/** Drain pending promise microtasks (the flush awaits the telemetry sink). */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i++) { await Promise.resolve(); }
}

// ── Fakes ────────────────────────────────────────────────────

interface LogCall {
  level: string;
  message: unknown;
  /** Extra args (error, meta) the log call carried. */
  args: unknown[];
}

function makeLogger(): { logger: Logger; calls: LogCall[] } {
  const calls: LogCall[] = [];
  const rec = (level: string,) => (message: unknown, ...args: unknown[]): void => {
    calls.push({ level, message, args, },);
  };

  const logger = {
    trace: rec("trace",),
    debug: rec("debug",),
    info: rec("info",),
    warn: rec("warn",),
    error: rec("error",),
    fatal: rec("fatal",),
    child: () => logger,
    addTransport: () => {},
    setBindings: () => {},
    flush: async () => {},
  };

  return { logger: logger as unknown as Logger, calls, };
}

interface ManagerCalls {
  llamaCpp: unknown[];
  llamaSwap: unknown[];
  sdCpp: unknown[];
  honkbox: unknown[];
  comfyui: unknown[];
}

function makeManager(behavior: {
  llamaCpp?: { port: number; pid: number } | null;
  llamaSwap?: { port: number; pid: number } | null;
  sdCpp?: { port: number; pid: number } | null;
  honkbox?: { port: number; pid: number } | null;
  comfyui?: { port: number; pid: number } | null;
  llamaCppError?: Error;
},): { manager: ServerExternalManager; calls: ManagerCalls } {
  const calls: ManagerCalls = { llamaCpp: [], llamaSwap: [], sdCpp: [], honkbox: [], comfyui: [], };
  const manager = {
    startLlamaCpp: async (cfg: unknown,) => {
      calls.llamaCpp.push(cfg,);
      if (behavior.llamaCppError) { throw behavior.llamaCppError; }
      return behavior.llamaCpp ?? null;
    },
    startLlamaSwap: async (cfg: unknown,) => {
      calls.llamaSwap.push(cfg,);
      return behavior.llamaSwap ?? null;
    },
    startSdCpp: async (cfg: unknown,) => {
      calls.sdCpp.push(cfg,);
      return behavior.sdCpp ?? null;
    },
    startHonkbox: async (cfg: unknown,) => {
      calls.honkbox.push(cfg,);
      return behavior.honkbox ?? null;
    },
    startComfyUI: async (cfg: unknown,) => {
      calls.comfyui.push(cfg,);
      return behavior.comfyui ?? null;
    },
  };

  return { manager: manager as unknown as ServerExternalManager, calls, };
}

// ── Fixtures ─────────────────────────────────────────────────

let db: Kysely<DB>;
let uploadDir: string;

// initBackgroundServices registers auto-started servers in the process-global
// provider registry. Snapshot the registry per test and drop whatever the
// test added, instead of trusting per-test bookkeeping: the old
// `registeredProviders` pushes drifted out of sync (two tests never recorded
// their names), so "mymodel"/"llama" survived the file and flipped
// isLlmGenerationConfigured() for routes/messages/reply.test.ts and
// create.coverage.test.ts in a shared-process run.
let registryBaseline: Set<string>;
let audioBaseline: Set<string>;

function makeConfig(overrides: {
  charactersEnabled?: boolean;
  autoStart?: Config["generation"]["autoStart"];
  defaultProvider?: string;
} = {},): Config {
  const config = structuredClone(createConfigSchema().defaults,) as Config;
  config.assets.uploadDir = uploadDir;
  if (overrides.charactersEnabled !== undefined) {
    config.characters.enabled = overrides.charactersEnabled;
  }

  config.generation.autoStart = overrides.autoStart;
  if (overrides.defaultProvider !== undefined) {
    config.generation.defaultProvider = overrides.defaultProvider;
  }

  return config;
}

async function countTemplateActors(): Promise<number> {
  const row = await db
    .selectFrom("actors",)
    .select((eb,) => eb.fn.countAll().as("n",))
    .where("import_spec", "=", "template",)
    .executeTakeFirst();

  return Number(row?.n ?? 0,);
}

beforeEach(async () => {
  ({ db, } = await createTestDb());
  uploadDir = mkdtempSync(join(tmpdir(), "ll-bg-assets-",),);
  registryBaseline = new Set(listProviders().map((p,) => p.name),);
  audioBaseline = new Set(listAudioProviders(),);
},);

afterEach(() => {
  rmSync(uploadDir, { recursive: true, force: true, },);
  for (const { name, } of listProviders()) {
    if (!registryBaseline.has(name,)) { unregisterProvider(name,); }
  }

  for (const id of listAudioProviders()) {
    if (!audioBaseline.has(id,)) { unregisterAudioProvider(id,); }
  }
},);

// ── Tests ────────────────────────────────────────────────────

describe("initBackgroundServices", () => {
  test("does nothing when characters are disabled and autoStart is unset", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({},);
    await initBackgroundServices(
      db,
      makeConfig({ charactersEnabled: false, autoStart: undefined, },),
      logger,
      manager,
    );

    expect(managerCalls.llamaCpp,).toHaveLength(0,);
    expect(managerCalls.llamaSwap,).toHaveLength(0,);
    expect(managerCalls.sdCpp,).toHaveLength(0,);
    expect(await countTemplateActors(),).toBe(0,);
    expect(calls.some((c,) => c.level === "debug" && String(c.message,).includes("autoStart not configured",)),).toBe(
      true,
    );
  });

  test("seeds character templates when characters are enabled", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, } = makeManager({},);
    await initBackgroundServices(db, makeConfig({ charactersEnabled: true, autoStart: undefined, },), logger, manager,);
    const seeded = await countTemplateActors();
    expect(seeded,).toBeGreaterThan(0,);
    const info = calls.find((c,) => c.level === "info" && String(c.message,).includes("character templates seeded",));
    expect(info,).toBeDefined();
  });

  test("character seeding is idempotent across boots", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, } = makeManager({},);
    const config = makeConfig({ charactersEnabled: true, autoStart: undefined, },);
    await initBackgroundServices(db, config, logger, manager,);
    const first = await countTemplateActors();
    expect(first,).toBeGreaterThan(0,);

    calls.length = 0;
    await initBackgroundServices(db, config, logger, manager,);
    expect(await countTemplateActors(),).toBe(first,);
    // created === 0 on the second boot → no "seeded" info line.
    expect(calls.some((c,) => c.level === "info" && String(c.message,).includes("character templates seeded",)),).toBe(
      false,
    );
  });

  test("logs a rejected background-init promise with the job name and the error", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, } = makeManager({ llamaCppError: new Error("llama boom",), },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);

    const failure = calls.find((c,) => c.level === "error" && String(c.message,).includes("background init failed",));
    expect(failure,).toBeDefined();
    expect(failure?.args?.[1],).toEqual({ module: "server", job: "llama.cpp", },);
    expect(failure?.args?.[0],).toMatchObject({ message: expect.stringContaining("llama boom",), },);
  });

  test("auto-starts standalone ComfyUI with the resolved config when enabled", async () => {
    const { logger, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({ comfyui: { port: 8188, pid: 1, }, },);
    const comfyui = {
      enabled: true,
      binary: "python",
      args: ["main.py", "--port", "8188",],
      baseUrl: "http://127.0.0.1:8188",
      readinessTimeoutMs: 1000,
    };

    await initBackgroundServices(
      db,
      makeConfig({ charactersEnabled: false, autoStart: { comfyui, }, },),
      logger,
      manager,
    );

    expect(managerCalls.comfyui,).toEqual([comfyui,],);
  });

  test("skips the standalone ComfyUI start when disabled or absent", async () => {
    const { logger, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({},);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: { comfyui: { enabled: false, binary: "python", args: [], }, },
      },),
      logger,
      manager,
    );

    expect(managerCalls.comfyui,).toHaveLength(0,);

    await initBackgroundServices(
      db,
      makeConfig({ charactersEnabled: false, autoStart: undefined, },),
      logger,
      manager,
    );

    expect(managerCalls.comfyui,).toHaveLength(0,);
  });

  test("stop() clears the regex telemetry flush timer", async () => {
    const { logger, } = makeLogger();
    const { manager, } = makeManager({},);
    const previousPrecision = process.env.TELEMETRY_REGEX_PRECISION;
    process.env.TELEMETRY_REGEX_PRECISION = "1";
    vi.useFakeTimers();
    try {
      // Fake telemetry sink: the flush has to resolve without real I/O so the
      // counter reset is observable in microtasks.
      const fakeDb = {
        insertInto: () => ({ values: () => ({ execute: async () => undefined, }), }),
      } as unknown as Db;

      const handle = await initBackgroundServices(
        fakeDb,
        makeConfig({ charactersEnabled: false, autoStart: undefined, },),
        logger,
        manager,
      );

      resetRegexTelemetry();
      recordRegexCall("test:pattern", true,);
      vi.advanceTimersByTime(60_000,);
      await flushMicrotasks();
      // The flush ran: the counters were written and reset.
      expect(getRegexTelemetrySnapshot(),).toHaveLength(0,);

      handle.stop();
      recordRegexCall("test:pattern", true,);
      vi.advanceTimersByTime(60_000,);
      await flushMicrotasks();
      // The timer is gone: the counters survive, i.e. no flush happened.
      expect(getRegexTelemetrySnapshot(),).toHaveLength(1,);
    } finally {
      vi.useRealTimers();
      setRegexTelemetryEnabled(false,);
      resetRegexTelemetry();
      if (previousPrecision === undefined) {
        delete process.env.TELEMETRY_REGEX_PRECISION;
      } else {
        process.env.TELEMETRY_REGEX_PRECISION = previousPrecision;
      }
    }
  });

  test("auto-starts llama.cpp and registers the provider under its alias", async () => {
    const { logger, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({ llamaCpp: { port: 9011, pid: 42, }, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, alias: "mymodel", }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);

    expect(managerCalls.llamaCpp,).toHaveLength(1,);
    // The auto-started server is reachable through the provider registry.
    expect(getProvider("mymodel",),).toBeDefined();
    // No defaultProvider configured → the auto-started server becomes it.
    expect(config.generation.defaultProvider,).toBe("mymodel",);
    expect(config.generation.defaultModels["mymodel"],).toBe("mymodel",);
  });

  test("llama.cpp defaults to the name 'llama' when no alias is set", async () => {
    const { logger, } = makeLogger();
    const { manager, } = makeManager({ llamaCpp: { port: 9011, pid: 42, }, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);
    expect(getProvider("llama",),).toBeDefined();
    expect(config.generation.defaultProvider,).toBe("llama",);
  });

  test("does not overwrite an existing defaultProvider", async () => {
    const { logger, } = makeLogger();
    const { manager, } = makeManager({ llamaCpp: { port: 9011, pid: 42, }, },);
    const config = makeConfig({
      charactersEnabled: false,
      defaultProvider: "existing",
      autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, alias: "mymodel", }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);
    expect(getProvider("mymodel",),).toBeDefined();
    expect(config.generation.defaultProvider,).toBe("existing",);
  });

  test("skips provider registration when llama.cpp fails to start", async () => {
    const { logger, } = makeLogger();
    const { manager, } = makeManager({ llamaCpp: null, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, alias: "broken", }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);
    expect(getProvider("broken",),).toBeUndefined();
    expect(config.generation.defaultProvider,).toBe("",);
  });

  test("does not overwrite an existing defaultModels entry for the auto-started server", async () => {
    const { logger, } = makeLogger();
    const { manager, } = makeManager({ llamaCpp: { port: 9011, pid: 42, }, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, alias: "mymodel", }, },
    },);

    config.generation.defaultModels["mymodel"] = "preexisting";
    await initBackgroundServices(db, config, logger, manager,);
    expect(getProvider("mymodel",),).toBeDefined();
    // ??= keeps the pre-existing model mapping.
    expect(config.generation.defaultModels["mymodel"],).toBe("preexisting",);
  });

  test("router-mode llama.cpp seeds capabilities and default model from discovery", async () => {
    const { logger, } = makeLogger();
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req,) {
        const pathname = new URL(req.url,).pathname;
        if (pathname === "/props") {
          return Response.json({ role: "router", build_info: "b2134-test", },);
        }

        if (pathname === "/v1/models") {
          return Response.json({
            data: [{
              id: "org/router-model:Q4_K_M",
              source: "cache",
              status: { value: "unloaded", },
              architecture: { input_modalities: ["text", "image",], output_modalities: ["text",], },
              context_length: 8192,
              owned_by: "llamacpp",
            },],
          },);
        }

        return new Response("not found", { status: 404, },);
      },
    },);

    const port = stub.port;
    if (port === undefined) { throw new Error("stub server missing port",); }

    try {
      const { manager, calls: managerCalls, } = makeManager({ llamaCpp: { port, pid: 42, }, },);
      const config = makeConfig({
        charactersEnabled: false,
        autoStart: { llamaCpp: { enabled: true, port, alias: "router", }, },
      },);

      await initBackgroundServices(db, config, logger, manager,);

      expect(managerCalls.llamaCpp,).toHaveLength(1,);
      expect(getProvider("router",),).toBeDefined();
      expect(config.generation.defaultProvider,).toBe("router",);
      expect(config.generation.defaultModels["router"],).toBe("org/router-model:Q4_K_M",);

      const rows = await db
        .selectFrom("model_capabilities",)
        .selectAll()
        .where("provider_id", "=", "router",)
        .execute();

      expect(rows,).toHaveLength(1,);
      expect(rows[0]?.model_id,).toBe("org/router-model:Q4_K_M",);
      expect(rows[0]?.context_window,).toBe(8192,);
      expect(rows[0]?.supports_vision,).toBe(1,);
    } finally {
      await stub.stop(true,);
    }
  });

  test("bootLlamaServerRouter returns empty limits when discovery fails", async () => {
    const { logger, } = makeLogger();
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("down", { status: 503, },),
    },);

    const port = stub.port;
    if (port === undefined) { throw new Error("stub server missing port",); }

    try {
      const result = await bootLlamaServerRouter({
        database: db,
        logger,
        providerName: "router-boot",
        port,
      },);

      expect(result,).toEqual({ models: {}, firstModelId: null, },);
    } finally {
      await stub.stop(true,);
    }
  });

  test("router-mode llama.cpp discovery failure warns and keeps the provider registered", async () => {
    const { logger, calls, } = makeLogger();
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("down", { status: 503, },),
    },);

    const port = stub.port;
    if (port === undefined) { throw new Error("stub server missing port",); }

    try {
      const { manager, } = makeManager({ llamaCpp: { port, pid: 42, }, },);
      const config = makeConfig({
        charactersEnabled: false,
        autoStart: { llamaCpp: { enabled: true, port, alias: "router-down", }, },
      },);

      await initBackgroundServices(db, config, logger, manager,);

      expect(getProvider("router-down",),).toBeDefined();
      expect(config.generation.defaultModels["router-down"],).toBe("router-down",);
      expect(
        calls.some((c,) => c.level === "warn" && String(c.message,).includes("router model discovery failed",)),
      ).toBe(true,);
    } finally {
      await stub.stop(true,);
    }
  });

  test("logs llama-swap readiness and failure", async () => {
    const ok = makeLogger();
    const okManager = makeManager({ llamaSwap: { port: 9012, pid: 7, }, },);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: { llamaSwap: { enabled: true, configPath: "/etc/llama-swap.yaml", }, },
      },),
      ok.logger,
      okManager.manager,
    );

    expect(ok.calls.some((c,) => c.level === "info" && String(c.message,).includes("llama-swap ready",)),).toBe(true,);

    const bad = makeLogger();
    const badManager = makeManager({ llamaSwap: null, },);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: { llamaSwap: { enabled: true, configPath: "/etc/llama-swap.yaml", }, },
      },),
      bad.logger,
      badManager.manager,
    );

    expect(
      bad.calls.some((c,) =>
        c.level === "warn" && String(c.message,).includes("llama-swap auto-start failed or skipped",)
      ),
    ).toBe(true,);
  });

  test("registers an openaiCompatible provider for the auto-started llama-swap proxy", async () => {
    const { logger, } = makeLogger();
    const swapPort = 20_000 + Math.floor(Math.random() * 20_000,);
    const { manager, calls: managerCalls, } = makeManager({
      llamaSwap: { port: swapPort, pid: 101, },
    },);

    const config = makeConfig({
      charactersEnabled: false,
      autoStart: {
        llamaSwap: { enabled: true, configPath: join(uploadDir, "llama-swap.yaml",), },
      },
    },);

    await initBackgroundServices(db, config, logger, manager,);

    expect(managerCalls.llamaSwap,).toHaveLength(1,);
    const provider = getProvider("llama-swap",);
    expect(provider,).toBeDefined();
    expect(provider?.capabilities.type,).toBe("openai-compatible",);
    const registered = provider as unknown as { state: { baseUrl: string } };
    expect(registered.state.baseUrl,).toBe(`http://127.0.0.1:${swapPort}/v1`,);
    expect(config.generation.defaultProvider,).toBe("llama-swap",);
    expect(config.generation.defaultModels["llama-swap"],).toBe("llama-swap",);
  });

  test("seeds the llama-swap provider and default model from the first configured YAML model", async () => {
    const { logger, } = makeLogger();
    const swapPort = 20_000 + Math.floor(Math.random() * 20_000,);
    const configPath = join(uploadDir, "llama-swap.yaml",);
    writeFileSync(configPath, "models:\n  alpha: {}\n  beta: {}\n",);
    const { manager, } = makeManager({ llamaSwap: { port: swapPort, pid: 102, }, },);

    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaSwap: { enabled: true, configPath, }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);

    const provider = getProvider("llama-swap",) as unknown as {
      state: { baseUrl: string; defaultModel: string };
    };

    expect(provider.state.baseUrl,).toBe(`http://127.0.0.1:${swapPort}/v1`,);
    expect(provider.state.defaultModel,).toBe("alpha",);
    expect(config.generation.defaultModels["llama-swap"],).toBe("alpha",);
  });

  test("follows YAML model order on a fresh boot and falls back when empty", async () => {
    const { logger, } = makeLogger();
    const configPath = join(uploadDir, "llama-swap.yaml",);
    writeFileSync(configPath, "models:\n  beta: {}\n  alpha: {}\n",);
    const { manager, } = makeManager({
      llamaSwap: { port: 20_000 + Math.floor(Math.random() * 20_000,), pid: 103, },
    },);

    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaSwap: { enabled: true, configPath, }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);
    expect(config.generation.defaultModels["llama-swap"],).toBe("beta",);

    writeFileSync(configPath, "models: {}\n",);
    const emptyConfig = makeConfig({
      charactersEnabled: false,
      autoStart: { llamaSwap: { enabled: true, configPath, }, },
    },);

    await initBackgroundServices(db, emptyConfig, logger, manager,);
    expect(emptyConfig.generation.defaultModels["llama-swap"],).toBe("llama-swap",);
  });

  test("applies admin system_config overrides to llama-swap auto-start", async () => {
    await setConfig(db, LLAMA_SWAP_AUTOSTART_ENABLED_KEY, "true", "test",);
    await setConfig(db, LLAMA_SWAP_AUTOSTART_CONFIG_PATH_KEY, "/srv/llama-swap.yml", "test",);
    await setConfig(db, LLAMA_SWAP_AUTOSTART_LISTEN_PORT_KEY, "9090", "test",);
    const manager = makeManager({ llamaSwap: { port: 9090, pid: 9, }, },);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: { llamaSwap: { enabled: false, configPath: "/etc/ignored.yaml", }, },
      },),
      makeLogger().logger,
      manager.manager,
    );

    expect(manager.calls.llamaSwap,).toEqual([
      { configPath: "/srv/llama-swap.yml", listenPort: 9090, },
    ],);
  });

  test("warns when sd-cpp fails to start and stays silent on success", async () => {
    const bad = makeLogger();
    const badManager = makeManager({ sdCpp: null, },);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: {
          sdCpp: { enabled: true, modelType: "checkpoint", modelPath: "/models/sd.safetensors", port: 9010, },
        },
      },),
      bad.logger,
      badManager.manager,
    );

    expect(
      bad.calls.some((c,) => c.level === "warn" && String(c.message,).includes("sd-cpp auto-start failed or skipped",)),
    ).toBe(true,);

    const good = makeLogger();
    const goodManager = makeManager({ sdCpp: { port: 9010, pid: 9, }, },);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: {
          sdCpp: { enabled: true, modelType: "checkpoint", modelPath: "/models/sd.safetensors", port: 9010, },
        },
      },),
      good.logger,
      goodManager.manager,
    );

    expect(good.calls.some((c,) => c.level === "warn"),).toBe(false,);
  });

  test("runs character seeding and all external server starts together", async () => {
    const { logger, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({
      llamaCpp: { port: 9011, pid: 1, },
      llamaSwap: { port: 9012, pid: 2, },
      sdCpp: { port: 9010, pid: 3, },
    },);

    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: true,
        autoStart: {
          llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, },
          llamaSwap: { enabled: true, configPath: "/etc/llama-swap.yaml", },
          sdCpp: { enabled: true, modelType: "checkpoint", modelPath: "/models/sd.safetensors", port: 9010, },
        },
      },),
      logger,
      manager,
    );

    expect(await countTemplateActors(),).toBeGreaterThan(0,);
    expect(managerCalls.llamaCpp,).toHaveLength(1,);
    expect(managerCalls.llamaSwap,).toHaveLength(1,);
    expect(managerCalls.sdCpp,).toHaveLength(1,);
  });

  test("autoStart present but nothing enabled launches no servers", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({},);
    await initBackgroundServices(db, makeConfig({ charactersEnabled: false, autoStart: {}, },), logger, manager,);
    expect(managerCalls.llamaCpp,).toHaveLength(0,);
    expect(managerCalls.llamaSwap,).toHaveLength(0,);
    expect(managerCalls.sdCpp,).toHaveLength(0,);
    // The "not configured" debug line only fires when autoStart is falsy.
    expect(calls.some((c,) => String(c.message,).includes("autoStart not configured",)),).toBe(false,);
  });

  test("seeds templates even when an external server fails to start", async () => {
    const { logger, } = makeLogger();
    const { manager, } = makeManager({ llamaCpp: null, },);
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: true,
        autoStart: { llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, alias: "broken", }, },
      },),
      logger,
      manager,
    );

    // Seeding is independent of the server start — Promise.allSettled lets both settle.
    expect(await countTemplateActors(),).toBeGreaterThan(0,);
    // The failed server did not register a provider.
    expect(getProvider("broken",),).toBeUndefined();
  });

  test("passes the full llama.cpp config through to the manager", async () => {
    const { logger, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({ llamaCpp: { port: 9011, pid: 42, }, },);
    const cfg = { enabled: true, modelPath: "/models/m.gguf", port: 9011, alias: "mymodel", };
    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: { llamaCpp: cfg, },
      },),
      logger,
      manager,
    );

    expect(managerCalls.llamaCpp,).toHaveLength(1,);
    expect(managerCalls.llamaCpp[0],).toEqual(cfg,);
  });

  test("starts llama-swap and sd-cpp when llama.cpp fails", async () => {
    const { logger, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({
      llamaCpp: null,
      llamaSwap: { port: 9012, pid: 7, },
      sdCpp: { port: 9010, pid: 9, },
    },);

    await initBackgroundServices(
      db,
      makeConfig({
        charactersEnabled: false,
        autoStart: {
          llamaCpp: { enabled: true, modelPath: "/models/m.gguf", port: 9011, },
          llamaSwap: { enabled: true, configPath: "/etc/llama-swap.yaml", },
          sdCpp: { enabled: true, modelType: "checkpoint", modelPath: "/models/sd.safetensors", port: 9010, },
        },
      },),
      logger,
      manager,
    );

    // Promise.allSettled: one failure does not prevent the others from starting.
    expect(managerCalls.llamaCpp,).toHaveLength(1,);
    expect(managerCalls.llamaSwap,).toHaveLength(1,);
    expect(managerCalls.sdCpp,).toHaveLength(1,);
  });

  test("auto-starts honkbox and registers its /v1 provider without hijacking defaultProvider", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({ honkbox: { port: 9051, pid: 11, }, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { honkbox: { enabled: true, }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);

    // Default port (9010) fills in when the config omits it.
    expect(managerCalls.honkbox,).toHaveLength(1,);
    expect(managerCalls.honkbox[0],).toMatchObject({ port: 9010, },);

    const provider = getProvider("honkbox",);
    expect(provider,).toBeDefined();
    // The provider points at the auto-started server's OpenAI-compatible /v1 root.
    const state = (provider as unknown as { state?: { baseUrl?: string } }).state;
    expect(state?.baseUrl,).toBe("http://127.0.0.1:9051/v1",);

    // Supplemental provider: generation routing stays untouched.
    expect(config.generation.defaultProvider,).toBe("",);

    // The capabilities probe runs at setup against the dead stub port and
    // fails — a failed probe logs a warn but keeps the provider registered.
    const warn = calls.find((c,) => c.level === "warn" && String(c.message,).includes("capabilities probe failed",));
    expect(warn,).toBeDefined();
    expect(getProvider("honkbox",),).toBeDefined();
  });

  test("honkbox auto-start failure registers no provider", async () => {
    const { logger, calls, } = makeLogger();
    const { manager, calls: managerCalls, } = makeManager({ honkbox: null, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { honkbox: { enabled: true, }, },
    },);

    await initBackgroundServices(db, config, logger, manager,);
    expect(managerCalls.honkbox,).toHaveLength(1,);
    expect(getProvider("honkbox",),).toBeUndefined();
    expect(calls.some((c,) => c.level === "warn" && String(c.message,).includes("honkbox auto-start failed",)),).toBe(
      true,
    );
  });

  test("registers audio providers after auto-start settles when cached probe enables audio.cpp", async () => {
    const port = 29_000 + Math.floor(Math.random() * 1_000,);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL,) => {
      const url = String(input,);
      if (url.endsWith("/capabilities",)) {
        return Response.json({
          api_version: "v1",
          features: { audio_cpp: { built: true, stt_families: [], tts_families: [], }, },
        },);
      }

      return Response.json({ data: [], },);
    }) as typeof fetch;

    const { logger, } = makeLogger();
    const { manager, } = makeManager({ honkbox: { port, pid: 5, }, },);
    const config = makeConfig({
      charactersEnabled: false,
      autoStart: { honkbox: { enabled: true, port, }, },
    },);

    try {
      await initBackgroundServices(db, config, logger, manager,);
      expect(getAudioProvider("stt:honkbox",)?.id,).toBe("stt:honkbox",);
      expect(getAudioProvider("tts:honkbox",)?.id,).toBe("tts:honkbox",);
    } finally {
      await flushMicrotasks();
      globalThis.fetch = originalFetch;
      clearHonkboxCapabilitiesCache();
    }
  });
});
