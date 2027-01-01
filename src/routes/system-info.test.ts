/**
 * Tests for system info routes.
 *
 * systemInfoRoutes returns an Elysia plugin. We test via its .handle() method.
 * No DB or network needed — the handler reads build identity (memoized) and config.
 */
import { beforeAll, describe, expect, test, } from "bun:test";
import { APP_VERSION, } from "../config/constants";
import { createLogger, } from "../logger";
import { systemInfoRoutes, } from "./system-info";

beforeAll(() => {
  try {
    createLogger({ level: "error", },);
  } catch {
    // Logger already initialized by another test file — reuse it.
  }
},);

describe("systemInfoRoutes", () => {
  test("GET /api/system/info returns 200 with expected shape", async () => {
    const app = systemInfoRoutes({ config: { federation: { nodeRole: "instance", }, }, } as never,);
    const res = await app.handle(new Request("http://localhost/api/system/info",),);
    expect(res.status,).toBe(200,);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name,).toBe("loop-lore",);
    expect(body.version,).toBe(APP_VERSION,);
    expect(body.nodeRole,).toBe("instance",);
    if (body.buildId !== undefined) {
      expect(typeof body.buildId,).toBe("string",);
      expect((body.buildId as string).length,).toBeGreaterThan(0,);
    }
  });

  test("defaults nodeRole to instance when config has no federation role", async () => {
    const app = systemInfoRoutes({ config: {}, } as never,);
    const res = await app.handle(new Request("http://localhost/api/system/info",),);
    expect(res.status,).toBe(200,);

    const body = (await res.json()) as { nodeRole: string };
    expect(body.nodeRole,).toBe("instance",);
  });

  test("serves under a custom prefix (v1 mount)", async () => {
    const app = systemInfoRoutes({ config: { federation: { nodeRole: "relay", }, }, } as never, "/api/v1",);
    const res = await app.handle(new Request("http://localhost/api/v1/system/info",),);
    expect(res.status,).toBe(200,);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name,).toBe("loop-lore",);
    expect(body.version,).toBe(APP_VERSION,);
    expect(body.nodeRole,).toBe("relay",);
  });

  test("unknown route returns 404", async () => {
    const app = systemInfoRoutes({ config: {}, } as never,);
    const res = await app.handle(new Request("http://localhost/api/system/nope",),);
    expect(res.status,).toBe(404,);
  });
});
