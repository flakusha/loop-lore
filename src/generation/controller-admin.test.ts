// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { readBody, registerBackupRoutes, registerGenerationAdminRoutes, } from "./controller-admin";

describe("generation admin routes", () => {
  test("readBody returns the already-parsed Elysia body", () => {
    const body = { prompt: "hello", };
    expect(readBody({ body, },),).toBe(body,);
    expect(readBody({ body: undefined, },),).toBeUndefined();
  });

  test("registerGenerationAdminRoutes registers the prompt, quota and test-connection routes", () => {
    const routes: string[] = [];
    const app = {
      post(path: string,) {
        routes.push(`POST ${path}`,);
        return app;
      },
      get(path: string,) {
        routes.push(`GET ${path}`,);
        return app;
      },
      delete(path: string,) {
        routes.push(`DELETE ${path}`,);
        return app;
      },
    } as unknown as Elysia;

    registerGenerationAdminRoutes(app, {
      database: {} as Kysely<DB>,
      config: {} as Config,
      prefix: "/api/v1",
    },);

    expect(routes,).toEqual([
      "POST /api/v1/generation/prompt",
      "POST /api/v1/generation/test-connection",
      "GET /api/v1/generation/quota-state",
      "POST /api/v1/generation/quota/override",
    ],);
  });

  test("registerBackupRoutes registers the backup tail routes", () => {
    const routes: string[] = [];
    const app = {
      post(path: string,) {
        routes.push(`POST ${path}`,);
        return app;
      },
      get(path: string,) {
        routes.push(`GET ${path}`,);
        return app;
      },
      delete(path: string,) {
        routes.push(`DELETE ${path}`,);
        return app;
      },
    } as unknown as Elysia;

    registerBackupRoutes(app, {
      database: {} as Kysely<DB>,
      config: {} as Config,
      prefix: "/api/v1",
    },);

    expect(routes,).toEqual([
      "GET /api/v1/settings/backups/hashes",
      "POST /api/v1/settings/backups/:id/restore",
      "DELETE /api/v1/settings/backups/:id",
    ],);
  });

  test("backup route handlers reject unauthenticated contexts", async () => {
    type Handler = (ctx: Record<string, unknown>,) => Promise<Response>;
    const handlers = new Map<string, Handler>();
    const capture = (method: string,) => (path: string, handler: Handler,) => {
      handlers.set(`${method} ${path}`, handler,);
      return app;
    };

    const app = {
      post: capture("POST",),
      get: capture("GET",),
      delete: capture("DELETE",),
    } as unknown as Elysia;

    registerBackupRoutes(app, {
      database: {} as Kysely<DB>,
      config: {} as Config,
      prefix: "/api/v1",
    },);

    const hashes = handlers.get("GET /api/v1/settings/backups/hashes",)!;
    const restore = handlers.get("POST /api/v1/settings/backups/:id/restore",)!;
    const remove = handlers.get("DELETE /api/v1/settings/backups/:id",)!;

    expect((await hashes({},)).status,).toBe(401,);
    expect((await restore({ body: { confirm: true, }, params: { id: "b1", }, },)).status,).toBe(401,);
    expect((await remove({ params: { id: "b1", }, },)).status,).toBe(401,);
  });

  test("generation admin route handlers reject unauthenticated contexts", async () => {
    createLogger({ level: "error", },);
    type Handler = (ctx: Record<string, unknown>,) => Promise<Response>;
    const handlers = new Map<string, Handler>();
    const capture = (method: string,) => (path: string, handler: Handler,) => {
      handlers.set(`${method} ${path}`, handler,);
      return app;
    };

    const app = {
      post: capture("POST",),
      get: capture("GET",),
      delete: capture("DELETE",),
    } as unknown as Elysia;

    registerGenerationAdminRoutes(app, {
      database: {} as Kysely<DB>,
      config: {} as Config,
      prefix: "/api/v1",
    },);

    const prompt = handlers.get("POST /api/v1/generation/prompt",)!;
    const testConnection = handlers.get("POST /api/v1/generation/test-connection",)!;
    const quotaState = handlers.get("GET /api/v1/generation/quota-state",)!;
    const quotaOverride = handlers.get("POST /api/v1/generation/quota/override",)!;

    expect((await prompt({ body: {}, },)).status,).toBe(401,);
    expect((await testConnection({ body: {}, },)).status,).toBe(401,);
    expect((await quotaState({},)).status,).toBe(401,);
    expect((await quotaOverride({ body: {}, },)).status,).toBe(401,);
  });
});
