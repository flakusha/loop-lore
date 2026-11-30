// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Auto-start init seam contract: without `[generation.autoStart]` configured
 * the boot hook schedules no jobs and never touches the server manager.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../config/schema/config";
import type { Db, } from "../db/schema";
import type { Logger, } from "../logger/types";
import type { ServerExternalManager, } from "../services/server-external-manager";
import { initAutoStartServers, type InitJob, } from "./init-auto-start";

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
});
