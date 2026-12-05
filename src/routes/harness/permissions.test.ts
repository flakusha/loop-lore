// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Route tests for the harness permission approval surface: authentication is
 * required, admins see/decide every ask, non-admins only their own (the queue
 * re-checks ownership), and an uncomposed runtime reads 503 (flow inert when
 * the integration is disabled). List/approve/deny round-trip the queue.
 *
 * Resource contract (parallel-safe): the queue lives on a per-test composed
 * runtime singleton, reset in beforeEach AND afterEach via
 * resetHarnessRuntime/resetHarnessAdminSettings; the fake adapters are
 * in-memory. No DB (these routes read no database), no ports, no fixed
 * paths — order-independent under the parallel runner.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { type HarnessAdapterFactory, PermissionAskGoneError, } from "../../integrations/harness/adapter-types";
import { resetHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { fakeFactory, } from "../../integrations/harness/fakes";
import { getHarnessRuntime, initHarnessRuntime, resetHarnessRuntime, } from "../../integrations/harness/runtime";
import { createLogger, getChildLogger, getLogger, type LogEntry, type Logger, setGlobalLogger, } from "../../logger";
import { deciderOf, harnessPermissionRoutes, requireCaller, } from "./permissions";

beforeEach(() => {
  resetHarnessAdminSettings();
  resetHarnessRuntime();
},);

afterEach(() => {
  resetHarnessAdminSettings();
  resetHarnessRuntime();
},);

/** Mount the routes on a fresh app with a fixed caller. */
function app(role: string | null, userId: string | null = "u1",): Elysia {
  const built = new Elysia({},)
    .derive(() => ({ userId, userRole: role, }))
    .use(harnessPermissionRoutes(),);

  return built as unknown as Elysia;
}

/** Hit a path on a fresh mounted app. */
function hit(role: string | null, method: string, path: string, userId: string | null = "u1",): Promise<Response> {
  return app(role, userId,).handle(new Request(`http://localhost${path}`, { method, },),);
}

const PROFILE: AcpProfileConfig = {
  name: "p",
  command: ["fake", "p",],
  fs: false,
  tiers: { fast: { model: "p/fast", capabilities: ["tools",], }, },
  tosGrayzoneAcknowledged: true,
};

/** Compose a runtime with one fake profile and probe its connection. */
async function composeRuntime(): Promise<void> {
  const { factory, } = fakeFactory({ p: { models: ["p/fast",], }, },);
  initHarnessRuntime({ enabled: true, profiles: [PROFILE,], }, factory,);
  await getHarnessRuntime()?.registry.ensureProbed("p",);
}

/** Compose a runtime whose connection answers decisions by throwing. */
async function composeThrowingRuntime(throw_: () => Error,): Promise<void> {
  const { factory: base, } = fakeFactory({ p: { models: ["p/fast",], }, },);
  const factory: HarnessAdapterFactory = async (profile, command, options,) => {
    const adapter = await base(profile, command, options,);
    return {
      ...adapter,
      respondPermission: () => {
        throw throw_();
      },
    };
  };

  initHarnessRuntime({ enabled: true, profiles: [PROFILE,], }, factory,);
  await getHarnessRuntime()?.registry.ensureProbed("p",);
}

/** Park one write-shaped ask on the composed runtime's queue. */
async function parkEditAsk(ownerUserId = "u1",): Promise<string> {
  const runtime = getHarnessRuntime();
  if (!runtime) { throw new Error("runtime not composed",); }
  const parked = await runtime.permissions.submit({
    profile: "p",
    pending: { params: { sessionId: "s", kind: "edit", }, kind: "edit", },
    sandboxRoot: process.cwd(),
    ownerUserId,
  },);

  if (parked.decision !== "pending") { throw new Error("expected the ask to park",); }

  return parked.id;
}

describe("harnessPermissionRoutes", () => {
  /** The three endpoints, typed so destructuring stays `string`. */
  const ENDPOINTS: Array<[method: string, path: string,]> = [
    ["GET", "/api/v1/harness/permissions",],
    ["POST", "/api/v1/harness/permissions/any/approve",],
    ["POST", "/api/v1/harness/permissions/any/deny",],
  ];

  it("denies an unauthenticated caller on every endpoint", async () => {
    await composeRuntime();
    const id = await parkEditAsk();
    for (const [method, path,] of ENDPOINTS) {
      const res = await hit("member", method, path.replace("any", id,), null,);
      expect(res.status,).toBe(401,);
    }
  });

  it("reads 503 on every endpoint when the runtime is not composed", async () => {
    for (const [method, path,] of ENDPOINTS) {
      const res = await hit("admin", method, path,);
      expect(res.status,).toBe(503,);
    }
  });

  it("lists parked asks FIFO with their fields", async () => {
    await composeRuntime();
    const id = await parkEditAsk();

    const res = await hit("admin", "GET", "/api/v1/harness/permissions",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { items: Array<Record<string, unknown>> };
    expect(body.items,).toHaveLength(1,);
    expect(body.items[0]?.id,).toBe(id,);
    expect(body.items[0]?.profile,).toBe("p",);
    expect(body.items[0]?.tool,).toBe("edit",);
    expect(body.items[0]?.cwd,).toBe(process.cwd(),);
  });

  it("a non-admin lists only their own parked asks", async () => {
    await composeRuntime();
    const own = await parkEditAsk("u1",);
    const foreign = await parkEditAsk("u2",);

    const res = await hit("member", "GET", "/api/v1/harness/permissions",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { items: Array<{ id: string }> };
    expect(body.items.map((item,) => item.id),).toEqual([own,],);
    expect(body.items.some((item,) => item.id === foreign),).toBe(false,);
  });

  it("an admin still lists every principal with a parked ask", async () => {
    await composeRuntime();
    const own = await parkEditAsk("u1",);
    const foreign = await parkEditAsk("u2",);

    const res = await hit("admin", "GET", "/api/v1/harness/permissions",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { items: Array<{ id: string }> };
    expect(body.items.map((item,) => item.id),).toEqual([own, foreign,],);
  });

  it("logs a not_owner refusal with the ask id, decider and code", async () => {
    await composeRuntime();
    const foreign = await parkEditAsk("u2",);

    const entries: LogEntry[] = [];
    let previous: Logger | null = null;
    try {
      previous = getLogger();
    } catch { /* no root logger yet */ }

    setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "warn", },),);
    try {
      const child = getChildLogger("routes.harness",);
      child?.addTransport({
        name: "capture",
        write: (entry,) => {
          entries.push(entry,);
          return Promise.resolve();
        },
        flush: () => Promise.resolve(),
      },);

      const res = await hit("member", "POST", `/api/v1/harness/permissions/${foreign}/deny`,);
      expect(res.status,).toBe(403,);
      await child?.flush();

      const refusal = entries.find((entry,) => entry.message === "harness permission decision refused: not owner");
      expect(refusal?.meta,).toMatchObject({ askId: foreign, decider: "u1", code: "not_owner", },);
    } finally {
      setGlobalLogger(previous as Logger,);
    }
  });

  it("a non-admin decides their own ask", async () => {
    await composeRuntime();
    const own = await parkEditAsk("u1",);
    await parkEditAsk("u2",);

    const res = await hit("member", "POST", `/api/v1/harness/permissions/${own}/deny`,);
    expect(res.status,).toBe(200,);
    expect(getHarnessRuntime()?.permissions.pendingCount(),).toBe(1,);
  });

  it("a non-admin deciding a foreign ask reads a typed 403", async () => {
    await composeRuntime();
    await parkEditAsk("u1",);
    const foreign = await parkEditAsk("u2",);

    const res = await hit("member", "POST", `/api/v1/harness/permissions/${foreign}/deny`,);
    expect(res.status,).toBe(403,);
    const body = await res.json() as { code: string };
    expect(body.code,).toBe("FORBIDDEN",);
    expect(getHarnessRuntime()?.permissions.pendingCount(),).toBe(2,);
  });

  it("an admin still decides another principal with a parked ask", async () => {
    await composeRuntime();
    await parkEditAsk("u1",);
    const foreign = await parkEditAsk("u2",);

    const res = await hit("admin", "POST", `/api/v1/harness/permissions/${foreign}/deny`,);
    expect(res.status,).toBe(200,);
    expect(getHarnessRuntime()?.permissions.pendingCount(),).toBe(1,);
  });

  it("approving an ask no option can carry reads 404 with its own code", async () => {
    const { factory, logs, } = fakeFactory({ p: { models: ["p/fast",], }, },);
    initHarnessRuntime({ enabled: true, profiles: [PROFILE,], }, factory,);
    await getHarnessRuntime()?.registry.ensureProbed("p",);
    const id = await parkEditAsk();

    const res = await hit("admin", "POST", `/api/v1/harness/permissions/${id}/approve`,);

    // The parked ask advertises no options, so the production adapter refuses
    // an allow it cannot carry instead of reporting a green approval.
    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string; code: string };
    expect(body.code,).toBe("PERMISSION_REFUSED",);
    expect(body.error,).toContain("the harness refused the decision",);
    expect(getHarnessRuntime()?.permissions.pendingCount(),).toBe(0,);
    expect(logs.get("p",)?.permissions,).toEqual([{ outcome: "allow_once", },],);
  });

  it("denying resolves the ask as reject_once", async () => {
    await composeRuntime();
    const id = await parkEditAsk();

    const res = await hit("admin", "POST", `/api/v1/harness/permissions/${id}/deny`,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean };
    expect(body.ok,).toBe(true,);
    expect(getHarnessRuntime()?.permissions.pendingCount(),).toBe(0,);
  });

  it("a refused decision reads 404 with its own code", async () => {
    const { factory, } = fakeFactory({ p: { models: ["p/fast",], refusePermissions: true, }, },);
    initHarnessRuntime({ enabled: true, profiles: [PROFILE,], }, factory,);
    await getHarnessRuntime()?.registry.ensureProbed("p",);
    const id = await parkEditAsk();

    const res = await hit("admin", "POST", `/api/v1/harness/permissions/${id}/approve`,);

    // The ask is gone (the harness answered), but the refusal keeps its own
    // code: a client can tell "refused" from "the ask is gone" without
    // reading the message. The status stays 404 either way.
    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string; code: string };
    expect(body.code,).toBe("PERMISSION_REFUSED",);
    expect(body.error,).toContain("the harness refused the decision",);
  });

  it("a decision against a vanished ask reads 404", async () => {
    await composeThrowingRuntime(() => new PermissionAskGoneError());
    const id = await parkEditAsk();

    const res = await hit("admin", "POST", `/api/v1/harness/permissions/${id}/approve`,);
    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string; code: string };
    expect(body.code,).toBe("NOT_FOUND",);
  });

  it("an undeliverable decision reads 503", async () => {
    await composeThrowingRuntime(() => new Error("channel closed",));
    const id = await parkEditAsk();

    const res = await hit("admin", "POST", `/api/v1/harness/permissions/${id}/approve`,);
    expect(res.status,).toBe(503,);
    const body = await res.json() as { error: string; code: string };
    expect(body.code,).toBe("SERVICE_UNAVAILABLE",);
  });

  it("an unknown request id reads 404", async () => {
    await composeRuntime();

    const res = await hit("admin", "POST", "/api/v1/harness/permissions/ghost/approve",);
    expect(res.status,).toBe(404,);
  });

  it("a disabled config composes no runtime, so the surface stays inert", async () => {
    initHarnessRuntime({ enabled: false, profiles: [], },);

    const res = await hit("admin", "GET", "/api/v1/harness/permissions",);
    expect(res.status,).toBe(503,);
  });
});

describe("deciderOf", () => {
  it("authorizes an admin caller as an admin decider", () => {
    expect(deciderOf({ userId: "u9", userRole: "admin", },),).toEqual({ userId: "u9", isAdmin: true, },);
  });

  it("authorizes a non-admin caller as a non-admin decider", () => {
    expect(deciderOf({ userId: "u1", userRole: "user", },),).toEqual({ userId: "u1", isAdmin: false, },);
  });

  it("defaults a caller without identity to an empty non-admin decider", () => {
    expect(deciderOf({},),).toEqual({ userId: "", isAdmin: false, },);
  });
});

describe("requireCaller", () => {
  it("passes an authenticated caller through", () => {
    expect(requireCaller({ userId: "u1", },),).toBeUndefined();
  });

  it("answers a caller without identity with 401", () => {
    const res = requireCaller({},);

    expect(res,).toBeInstanceOf(Response,);
    expect((res as Response).status,).toBe(401,);
  });
});
