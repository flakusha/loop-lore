// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Auto-start init seam contract: without `[generation.autoStart]` configured
 * the boot hook schedules no jobs and never touches the server manager. With
 * honkbox enabled, discovery fills the provider's model map; a failed probe
 * leaves the configured fallback and an empty map.
 */
import { afterAll, afterEach, describe, expect, mock, test, } from "bun:test";
import { listModelCapabilities, } from "../admin/model-capabilities";
import type { ProviderInstanceConfig, } from "../config/schema";
import type { Config, } from "../config/schema/config";
import type { Db, } from "../db/index";
import * as realGeneration from "../generation";
import type { Logger, } from "../logger/types";
import type { ServerExternalManager, } from "../services/server-external-manager";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import type { InitJob, } from "./init-auto-start";

// Value-snapshot BEFORE any mock.module call: bun rewrites the namespace's live
// bindings when a mock registers, so restoring with the bare namespace would
// hand later files the stub instead of the real generation module.
const REAL_GENERATION: Record<string, unknown> = { ...realGeneration, };

/** Captures the provider config the honkbox job hands to the registry. */
const captured: { name?: string; config?: ProviderInstanceConfig } = {};
const warnings: string[] = [];

// Bun's mock.module is process-global: capture the constructor config without
// standing up a real generation stack, then restore the real module in afterAll
// so the stub cannot leak into later files in a shared-process run.
mock.module("../generation", () => ({
  OpenAiCompatibleProvider: class {
    constructor(config: ProviderInstanceConfig,) {
      captured.config = config;
    }
  },
  registerProvider: (name: string, provider: unknown,) => {
    captured.name = name;
    void provider;
  },
}),);

// Static import would evaluate ./init-auto-start before mock.module replaces
// ../generation, so the seam must be loaded after the mock is installed.
const { initAutoStartServers, } = await import("./init-auto-start");

afterAll(() => {
  mock.module("../generation", () => ({ ...REAL_GENERATION, }),);
},);

const running: Bun.Server<never>[] = [];

afterEach(() => {
  for (const server of running.splice(0,)) { server.stop(true,); }
  delete captured.name;
  delete captured.config;
  warnings.length = 0;
},);

/** Stub honkbox: catalog on /models, 404 capabilities (probe degrades off). */
function serveHonkbox(modelsStatus: number,): Bun.Server<never> {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req,) => {
      const path = new URL(req.url,).pathname;
      if (path === "/v1/models") {
        return modelsStatus === 200
          ? Response.json({
            data: [
              { id: "local-chat", slug: "llm:qwen", kind: "llm", },
              { id: "sd-xl", slug: "comfy:sd-xl", kind: "sd", },
            ],
          },)
          : new Response("busy", { status: modelsStatus, },);
      }

      return new Response("not found", { status: 404, },);
    },
  },);

  running.push(server,);
  return server;
}

/** Build the boot seam: one honkbox job awaited before assertions. */
async function runHonkbox(server: Bun.Server<never>, database: Db,): Promise<void> {
  const config = {
    generation: {
      autoStart: {
        honkbox: { enabled: true, port: server.port, model: "configured-chat", },
      },
    },
  } as Config;

  const logger = {
    debug: () => {},
    info: () => {},
    warn: (message: string,) => {
      warnings.push(message,);
    },
    error: () => {},
  } as unknown as Logger;

  const manager = {
    startHonkbox: async () => ({ port: server.port, }),
  } as unknown as ServerExternalManager;

  const jobs: InitJob[] = [];
  await initAutoStartServers(database, config, logger, manager, jobs,);
  await Promise.all(jobs.map((job,) => job.promise),);
}

describe("initAutoStartServers", () => {
  test("schedules nothing when autoStart is not configured", async () => {
    const jobs: InitJob[] = [];
    let managerTouched = false;
    // Structural stand-ins for the not-taken path: the config carries no
    // autoStart section, so the database, logger and manager are never used.
    const database = {
      selectFrom: () => {
        throw new Error("must not be reached",);
      },
    } as unknown as Db;

    const config = { generation: {}, } as Config;
    const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, } as unknown as Logger;
    const manager = new Proxy({} as ServerExternalManager, {
      get: () => () => {
        managerTouched = true;
      },
    },);

    await initAutoStartServers(database, config, logger, manager, jobs,);

    expect(jobs,).toEqual([],);
    expect(managerTouched,).toBe(false,);
  });

  test("registers honkbox with discovered models from the catalog", async () => {
    const fixture = await createTestDb();
    try {
      const server = serveHonkbox(200,);

      await runHonkbox(server, fixture.db,);

      expect(captured.name,).toBe("honkbox",);
      expect(captured.config?.model,).toBe("configured-chat",);
      expect(Object.keys(captured.config?.models ?? {},),).toEqual(["local-chat", "sd-xl",],);
      expect(captured.config?.models["local-chat"],).toEqual({ contextLimit: 0, maxOutput: 0, },);

      const capabilities = await listModelCapabilities(fixture.db, "honkbox",);
      expect(capabilities.map((row,) => row.modelId),).toEqual(["local-chat", "sd-xl",],);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("keeps the configured model and empty map when discovery fails", async () => {
    const fixture = await createTestDb();
    try {
      const server = serveHonkbox(503,);

      await runHonkbox(server, fixture.db,);

      expect(captured.name,).toBe("honkbox",);
      expect(captured.config?.model,).toBe("configured-chat",);
      expect(captured.config?.models,).toEqual({},);
      expect(warnings.some((message,) => message.includes("model discovery failed",)),).toBe(true,);
      expect(await listModelCapabilities(fixture.db, "honkbox",),).toEqual([],);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
