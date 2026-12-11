// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route coverage for src/generation/lora/routes/discover.ts.
 *
 * Drives `POST /api/lora/discover` through in-process Elysia handles against
 * real loopback HTTP stubs — no module mocks. Covers the auth gate, the
 * single-backend branch (explicit `baseUrl` and config-resolved `baseUrl`),
 * and the all-backends aggregation branch (including a `{}` body).
 */
import { beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../../config/schema";
import { clearDiscoveryCache, } from "../discovery";
import { discoverRoutes, } from "./discover";

// ── Fixtures ─────────────────────────────────────────────

/** ComfyUI `/object_info` body exposing two LoraLoader LoRA filenames. */
const COMFY_OBJECT_INFO = {
  LoraLoader: {
    input: {
      required: {
        lora_name: [["style/anime.safetensors", "detail/detailer.v1.pt",], {},],
      },
    },
  },
};

/** sd.cpp `/sd-api/v1/models` body: one LoRA file plus one non-LoRA entry. */
const SDCPP_MODELS = {
  data: [
    {
      id: "photo.safetensors",
      object: "model",
      created: 1,
      owned_by: "local",
      root: "photo.safetensors",
      location: "/models/photo.safetensors",
    },
    { id: "readme.txt", object: "model", created: 1, owned_by: "local", },
  ],
};

/** Response body of `POST /api/lora/discover`. */
interface DiscoverBody {
  ok: boolean;
  models?: { name: string; filename: string; path: string; backend: string }[];
  results?: { backend: string; error?: string }[];
  errors?: string[];
  error?: string;
  code?: string;
}

/** A running loopback stub server plus the paths it was asked for. */
interface Stub {
  origin: string;
  paths: string[];
  stop: () => Promise<void>;
}

/**
 * Start a real loopback HTTP stub on a kernel-assigned port.
 *
 * Always ephemeral. These stubs must not reserve a fixed host-global port:
 * concurrent worktrees on one machine then collide, and the collision is
 * invisible in isolation — the suite only fails under parallel runs.
 * @param handler - Produces the response for a request path
 * @returns The running stub
 */
function startStub(handler: (path: string,) => Response,): Stub {
  const paths: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (req,) => {
      const path = new URL(req.url,).pathname;
      paths.push(path,);
      return handler(path,);
    },
  },);

  return {
    origin: `http://127.0.0.1:${server.port}`,
    paths,
    stop: async () => {
      await server.stop(true,);
    },
  };
}

/**
 * Minimal ImageProviderConfig for an apiFamily + baseUrl.
 * @param apiFamily
 * @param baseUrl
 */
function provider(apiFamily: string, baseUrl: string,): Record<string, unknown> {
  return {
    name: `${apiFamily}-provider`,
    label: `${apiFamily} Provider`,
    baseUrl,
    apiFamily,
    defaults: { model: "default", steps: 20, width: 512, height: 512, },
    timeout: 10_000,
    generationTimeout: 60_000,
  };
}

/** Config carrying the given sd[] providers. */
function configWithSd(sd: unknown[],): Config {
  return {
    generation: { providers: { sd: sd as never, }, },
  } as unknown as Config;
}

/** Discover app behind an auth-injecting derive (mirrors server middleware). */
function authedApp(config: Config,) {
  return new Elysia()
    .derive(() => ({ userId: "sm-cov-user", userRole: "admin", }))
    .use(discoverRoutes(config,),);
}

/** POST helper with a JSON body. */
function post(path: string, body: unknown,): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

// An omitted `backend` reaches the all-backends branch through `app.handle`.

beforeEach(() => {
  clearDiscoveryCache();
},);

// ── Tests ────────────────────────────────────────────────

describe("POST /api/lora/discover — auth gate", () => {
  test("rejects unauthenticated callers", async () => {
    const app = discoverRoutes({} as Config,);
    const res = await app.handle(post("/api/lora/discover", {},),);
    expect(res.status,).toBe(401,);
    const body = await res.json() as DiscoverBody;
    expect(body.error,).toBe("Unauthorized",);
    expect(body.code,).toBe("UNAUTHORIZED",);
  });

  test("rejects an authenticated context with an empty userId (default-deny)", async () => {
    // The gate is `if (!userId)`, so a falsy-but-present identity is denied
    // too; a future `userId === null` refactor would silently allow it.
    const app = new Elysia()
      .derive(() => ({ userId: "", userRole: "admin", }))
      .use(discoverRoutes({} as Config,),);

    const res = await app.handle(post("/api/lora/discover", {},),);
    expect(res.status,).toBe(401,);
    const body = await res.json() as DiscoverBody;
    expect(body.code,).toBe("UNAUTHORIZED",);
  });

  test("returns 403 for an authenticated non-admin (default-deny on admin.system)", async () => {
    // Discovery triggers backend scans shared by every user, so the route is
    // admin-only; a plain authenticated caller must be denied, not served.
    const app = new Elysia()
      .derive(() => ({ userId: "sm-cov-user", userRole: "user", }))
      .use(discoverRoutes({} as Config,),);

    const res = await app.handle(post("/api/lora/discover", {},),);
    expect(res.status,).toBe(403,);
    const body = await res.json() as DiscoverBody;
    expect(body.code,).toBe("FORBIDDEN",);
  });
});

describe("POST /api/lora/discover — single backend", () => {
  test("discovers comfyui from an explicit baseUrl", async () => {
    const stub = startStub(() => Response.json(COMFY_OBJECT_INFO,));
    try {
      const app = authedApp(configWithSd([],),);
      const res = await app.handle(
        post("/api/lora/discover", { backend: "comfyui", baseUrl: stub.origin, forceRefresh: true, },),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(true,);
      expect(body.models,).toEqual([
        {
          name: "style/anime",
          filename: "style/anime.safetensors",
          path: "style/anime.safetensors",
          backend: "comfyui",
        },
        {
          name: "detail/detailer.v1",
          filename: "detail/detailer.v1.pt",
          path: "detail/detailer.v1.pt",
          backend: "comfyui",
        },
      ],);

      expect(stub.paths,).toEqual(["/object_info",],);
    } finally {
      await stub.stop();
    }
  });

  test("resolves the sd-server baseUrl from the sdcpp provider config", async () => {
    const stub = startStub(() => Response.json(SDCPP_MODELS,));
    try {
      const app = authedApp(configWithSd([provider("sdcpp", stub.origin,),],),);
      const res = await app.handle(post("/api/lora/discover", { backend: "sd-server", forceRefresh: true, },),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(true,);
      expect(body.models,).toEqual([
        {
          name: "photo",
          filename: "photo.safetensors",
          path: "/models/photo.safetensors",
          backend: "sd-server",
        },
      ],);

      expect(stub.paths,).toEqual(["/sd-api/v1/models",],);
    } finally {
      await stub.stop();
    }
  });

  test("resolves the comfyui baseUrl from the comfyui provider config", async () => {
    // Config-driven (not the body `baseUrl` override above) so the resolver
    // read is actually exercised. The default 8188/9010 fallback is asserted
    // directly in routes.test.ts — proving it here required reserving those
    // host-global ports, which collide whenever two worktrees test at once.
    const stub = startStub(() => Response.json(COMFY_OBJECT_INFO,));
    try {
      const app = authedApp(configWithSd([provider("comfyui", stub.origin,),],),);
      const res = await app.handle(post("/api/lora/discover", { backend: "comfyui", forceRefresh: true, },),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(true,);
      expect(body.models?.map((m,) => m.name),).toEqual(["style/anime", "detail/detailer.v1",],);
      expect(stub.paths,).toEqual(["/object_info",],);
    } finally {
      await stub.stop();
    }
  });
});

describe("POST /api/lora/discover — all backends", () => {
  /** Serves the ComfyUI body on /object_info and the sd.cpp body elsewhere. */
  function backendHandler(path: string,): Response {
    if (path === "/object_info") { return Response.json(COMFY_OBJECT_INFO,); }
    if (path === "/sd-api/v1/models") { return Response.json(SDCPP_MODELS,); }
    return new Response("not found", { status: 404, },);
  }

  test("a `{}` HTTP body discovers every configured backend", async () => {
    const stub = startStub(backendHandler,);
    try {
      const app = authedApp(configWithSd([provider("comfyui", stub.origin,), provider("sdcpp", stub.origin,),],),);
      const res = await app.handle(post("/api/lora/discover", {},),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(true,);
      expect(body.models?.map((m,) => m.backend),).toEqual(["comfyui", "comfyui", "sd-server",],);
      expect(body.results?.map((r,) => r.backend),).toEqual(["comfyui", "sd-server",],);
      expect(stub.paths.toSorted(),).toEqual(["/object_info", "/sd-api/v1/models",],);
    } finally {
      await stub.stop();
    }
  });

  test("aggregates models from every configured backend", async () => {
    const stub = startStub(backendHandler,);
    try {
      const app = authedApp(configWithSd([provider("comfyui", stub.origin,), provider("sdcpp", stub.origin,),],),);
      const res = await app.handle(post("/api/lora/discover", { forceRefresh: true, },),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(true,);
      expect(body.models?.map((m,) => m.backend),).toEqual(["comfyui", "comfyui", "sd-server",],);
      expect(body.models?.map((m,) => m.name),).toEqual(["style/anime", "detail/detailer.v1", "photo",],);
      expect(body.results?.map((r,) => r.backend),).toEqual(["comfyui", "sd-server",],);
      expect(body.errors,).toBeUndefined();
      expect(stub.paths.toSorted(),).toEqual(["/object_info", "/sd-api/v1/models",],);
    } finally {
      await stub.stop();
    }
  });

  test("keeps successful backends and reports the failing one", async () => {
    const stub = startStub((path,) =>
      path === "/object_info" ? new Response("boom", { status: 500, },) : Response.json(SDCPP_MODELS,)
    );

    try {
      const app = authedApp(configWithSd([provider("comfyui", stub.origin,), provider("sdcpp", stub.origin,),],),);
      const res = await app.handle(post("/api/lora/discover", { forceRefresh: true, },),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(false,);
      expect(body.models?.map((m,) => m.backend),).toEqual(["sd-server",],);
      expect(body.errors,).toHaveLength(1,);
      expect(body.errors?.[0]?.startsWith("ComfyUI returned 500",),).toBe(true,);
      expect(body.results,).toHaveLength(2,);
      expect(body.results?.[0]?.error,).toBe(body.errors?.[0],);
    } finally {
      await stub.stop();
    }
  });

  test("the aggregate branch probes only configured families", async () => {
    // Only a ComfyUI provider is configured: sd.cpp's localhost fallback must
    // not be probed just because the backend list used to be unconditional.
    const stub = startStub((path,) =>
      path === "/object_info" ? Response.json(COMFY_OBJECT_INFO,) : new Response("not found", { status: 404, },)
    );

    try {
      const app = authedApp(configWithSd([provider("comfyui", stub.origin,),],),);
      const res = await app.handle(post("/api/lora/discover", {},),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as DiscoverBody;
      expect(body.ok,).toBe(true,);
      expect(body.results?.map((r,) => r.backend),).toEqual(["comfyui",],);
      expect(body.models?.map((m,) => m.backend),).toEqual(["comfyui", "comfyui",],);
      expect(body.errors,).toBeUndefined();
      expect(stub.paths,).toEqual(["/object_info",],);
    } finally {
      await stub.stop();
    }
  });

  test("returns ok with empty results when no sd provider is configured", async () => {
    const app = authedApp(configWithSd([],),);
    const res = await app.handle(post("/api/lora/discover", {},),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as DiscoverBody;
    expect(body.ok,).toBe(true,);
    expect(body.models,).toEqual([],);
    expect(body.results,).toEqual([],);
    expect(body.errors,).toBeUndefined();
  });
});
