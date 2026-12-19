// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Authentication-branch coverage for the LoRA HTTP routes
 * (src/generation/lora/routes/validate.ts, discover.ts, management.ts).
 *
 * Every endpoint rejects unauthenticated callers with 401 before touching
 * any backend. Authenticated management/validate paths read only in-memory
 * state (discovery cache, pure config validation) and are tested through
 * an auth-injecting derive; live-backend discovery stays in integration
 * tests. All calls run through in-process Elysia handles — no network.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../../config/schema";
import { cachedDiscovery, } from "../../discovery-cache";
import { clearDiscoveryCache, } from "../discovery";
import { discoverRoutes, } from "./discover";
import { loraManagementRoutes, } from "./management";
import { loraValidateRoutes, } from "./validate";

/** Validate app behind an auth-injecting derive (mirrors server middleware). */
function validateApp() {
  return new Elysia()
    .derive(() => ({ userId: "sm-cov-user", userRole: "user", }))
    .use(loraValidateRoutes(),);
}

/** Management app behind an auth-injecting derive (admin: /clear is admin-gated). */
function managementApp() {
  return new Elysia()
    .derive(() => ({ userId: "sm-cov-admin", userRole: "admin", }))
    .use(loraManagementRoutes(),);
}

/** Management app whose authenticated caller is a plain (non-admin) user. */
function nonAdminManagementApp() {
  return new Elysia()
    .derive(() => ({ userId: "sm-cov-user", userRole: "user", }))
    .use(loraManagementRoutes(),);
}

/** POST helper with a JSON body and no auth context. */
function post(path: string, body: unknown,): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

/** GET helper with no auth context. */
function get(path: string,): Request {
  return new Request(`http://localhost${path}`, { method: "GET", },);
}

describe("LoRA routes — unauthenticated callers get 401", () => {
  test("POST /api/lora/validate rejects without auth", async () => {
    const app = loraValidateRoutes();
    const res = await app.handle(post("/api/lora/validate", {
      name: "test-lora",
      strength: 0.5,
      backend: "comfyui",
    },),);

    expect(res.status,).toBe(401,);
    const body = await res.json() as { error: string; code: string };
    expect(body.code,).toBe("UNAUTHORIZED",);
  });

  test("POST /api/lora/discover rejects without auth", async () => {
    // Auth gate runs before the handler reads config, so an empty stub is
    // sufficient — and keeps this test hermetic (loadConfig needs the
    // global logger, which unit-test processes may not initialize).
    const app = discoverRoutes({} as Config,);
    const res = await app.handle(post("/api/lora/discover", {},),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/lora/list rejects without auth", async () => {
    const app = loraManagementRoutes();
    const res = await app.handle(get("/api/lora/list",),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/lora/status rejects without auth", async () => {
    const app = loraManagementRoutes();
    const res = await app.handle(get("/api/lora/status",),);
    expect(res.status,).toBe(401,);
  });

  test("POST /api/lora/clear rejects without auth", async () => {
    const app = loraManagementRoutes();
    const res = await app.handle(post("/api/lora/clear", {},),);
    expect(res.status,).toBe(401,);
  });
});

describe("LoRA routes — admin-gated paths reject a plain user", () => {
  test("POST /api/lora/clear returns 403 without admin.system", async () => {
    const app = nonAdminManagementApp();
    const res = await app.handle(post("/api/lora/clear", { backend: "comfyui", },),);
    expect(res.status,).toBe(403,);
    const body = await res.json() as { code: string };
    expect(body.code,).toBe("FORBIDDEN",);
  });

  test("GET /api/lora/list stays open to a plain user", async () => {
    // Only the mutating /clear path is gated; read-only cache reads are not.
    const app = nonAdminManagementApp();
    const res = await app.handle(get("/api/lora/list",),);
    expect(res.status,).toBe(200,);
  });
});

describe("LoRA routes — authenticated in-memory paths", () => {
  test("POST /api/lora/validate accepts a valid config", async () => {
    const app = validateApp();
    const res = await app.handle(post("/api/lora/validate", {
      name: "test-lora",
      strength: 0.5,
      backend: "comfyui",
    },),);

    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; config: { name: string } };
    expect(body.ok,).toBe(true,);
    expect(body.config.name,).toBe("test-lora",);
  });

  test("GET /api/lora/list returns the cache snapshot", async () => {
    const app = managementApp();
    const res = await app.handle(get("/api/lora/list",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; count: number; models: unknown[] };
    expect(body.ok,).toBe(true,);
    expect(body.count,).toBe(body.models.length,);
  });

  test("GET /api/lora/list honors backend and search filters", async () => {
    const app = managementApp();
    const res = await app.handle(get("/api/lora/list?backend=comfyui&search=nope",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; models: unknown[] };
    expect(body.ok,).toBe(true,);
    expect(Array.isArray(body.models,),).toBe(true,);
  });

  test("GET /api/lora/list without a filter includes every backend", async () => {
    clearDiscoveryCache();
    try {
      await cachedDiscovery("comfyui:list-all", async () => ({
        backend: "comfyui",
        models: [{ name: "c-model", filename: "c.safetensors", path: "c.safetensors", backend: "comfyui", },],
        timestamp: Date.now(),
      }),);

      await cachedDiscovery("sd-server:list-all", async () => ({
        backend: "sd-server",
        models: [{ name: "s-model", filename: "s.safetensors", path: "s.safetensors", backend: "sd-server", },],
        timestamp: Date.now(),
      }),);

      const app = managementApp();
      const all = await app.handle(get("/api/lora/list",),);
      expect(all.status,).toBe(200,);
      const allBody = await all.json() as { models: { backend: string }[] };
      expect(allBody.models.map((m,) => m.backend),).toEqual(["comfyui", "sd-server",],);

      const filtered = await app.handle(get("/api/lora/list?backend=sd-server",),);
      const filteredBody = await filtered.json() as { models: { backend: string }[] };
      expect(filteredBody.models.map((m,) => m.backend),).toEqual(["sd-server",],);
    } finally {
      clearDiscoveryCache();
    }
  });

  test("GET /api/lora/status returns cache status", async () => {
    const app = managementApp();
    const res = await app.handle(get("/api/lora/status",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean };
    expect(body.ok,).toBe(true,);
  });

  test("POST /api/lora/clear clears a backend cache", async () => {
    const app = managementApp();
    const res = await app.handle(post("/api/lora/clear", { backend: "comfyui", },),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; cleared: string };
    expect(body.ok,).toBe(true,);
    expect(body.cleared,).toBe("comfyui",);
  });

  test("POST /api/lora/clear with no backend clears all backends", async () => {
    const app = managementApp();
    const res = await app.handle(post("/api/lora/clear", {},),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; cleared: string };
    expect(body.cleared,).toBe("all",);
  });

  test("POST /api/lora/clear with no backend leaves foreign cache keys intact", async () => {
    const key = "ivss:lora-clear-probe";
    await cachedDiscovery(key, async () => "sentinel",);
    const app = managementApp();
    const res = await app.handle(post("/api/lora/clear", {},),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; cleared: string };
    expect(body.cleared,).toBe("all",);
    const after = await cachedDiscovery(key, async () => "replaced",);
    expect(after,).toBe("sentinel",);
  });

  test("GET /api/lora/status counts only LoRA-owned entries", async () => {
    clearDiscoveryCache();
    try {
      await cachedDiscovery("comfyui:status-probe", async () => ({ models: [], timestamp: 0, backend: "comfyui", }),);
      await cachedDiscovery("ivss:status-probe", async () => ({ models: [], timestamp: 0, backend: "comfyui", }),);
      const app = managementApp();
      const res = await app.handle(get("/api/lora/status",),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as { entries: number; nextExpiration: number | null };
      expect(body.entries,).toBe(1,);
      expect(body.nextExpiration,).not.toBeNull();
    } finally {
      clearDiscoveryCache();
    }
  });
});
