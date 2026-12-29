// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import {
  actorLicensing,
  actorLicensingFactory,
} from "./actor-licensing";
import {
  type ActorLicensingState,
  type CharacterLicensing,
  LICENSE_TYPES,
} from "./actor-licensing-model";

// Serial: tests share the module-level fetch log — --concurrent interleaving breaks them.
const test = bunTest.serial;

// ── Mock ../htmx (must precede importing ./actor-licensing) ──
type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({}, { status: 404, },);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: (async (url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      const res = await handler(url, opts,);
      if (res.ok) { return res; }
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text,);
      } catch {
        // plain-text error body
      }

      throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
    }) satisfies ApiFetchMock,
  }),);
}

const baseCtx = (): ActorLicensingState & Record<string, unknown> => {
  const state = Object.create(actorLicensing,) as ActorLicensingState & Record<string, unknown>;
  state._licActorId = null;
  state.license = null;
  state.licenseForm = {
    license_type: "proprietary",
    custom_license_text: "",
    attribution: "",
    allow_derivatives: true,
    allow_commercial: false,
    share_alike: false,
  };

  state.licenseLoading = false;
  state.licenseSaving = false;
  state.licenseError = "";
  state.licenseDirty = false;
  return state;
};

/** Drain pending microtasks (a body read is several awaits deep). */
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve,) => setImmediate(resolve,));
};

afterEach(() => {
  calls = [];
  handler = async () => Response.json({}, { status: 404, },);
},);

describeOrSkip("actorLicensing.setActorId", () => {
  test("binds and clears prior state", () => {
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    expect(ctx._licActorId,).toBe("actor-1",);
    expect(ctx.license,).toBeNull();
    expect(ctx.licenseDirty,).toBe(false,);
  });

  test("no-op when actor unchanged", () => {
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    ctx.licenseDirty = true;
    ctx.setActorId("actor-1",);
    expect(ctx.licenseDirty,).toBe(true,);
  });
},);

describeOrSkip("actorLicensing.loadLicensing", () => {
  const sampleLicensing: CharacterLicensing = {
    id: "lic-1",
    actor_id: "actor-1",
    license_type: "cc_by_nc_sa",
    custom_license_text: null,
    attribution: "Original by Aria",
    allow_derivatives: 1,
    allow_commercial: 0,
    share_alike: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  test("no-op without actor id", async () => {
    const ctx = baseCtx();
    await ctx.loadLicensing();
    expect(calls,).toHaveLength(0,);
  });

  test("populates license + form on 200", async () => {
    handler = async () => Response.json(sampleLicensing,);
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    await flush();
    expect(ctx.license?.id,).toBe("lic-1",);
    expect(ctx.licenseForm.license_type,).toBe("cc_by_nc_sa",);
    expect(ctx.licenseForm.allow_commercial,).toBe(false,);
    expect(ctx.licenseForm.share_alike,).toBe(true,);
  });

  test("treats 404 as 'no license yet'", async () => {
    handler = async () => Response.json({}, { status: 404, },);
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    await flush();
    expect(ctx.license,).toBeNull();
    expect(ctx.licenseError,).toBe("",);
  });

  test("captures error on non-OK non-404", async () => {
    handler = async () => Response.json({}, { status: 500, },);
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    await flush();
    expect(ctx.licenseError,).toBeTruthy();
  });

  test("records error on network failure", async () => {
    handler = async () => {
      throw new Error("net",);
    };

    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    await flush();
    expect(ctx.licenseError,).toBeTruthy();
  });

  test("stale A response does not clobber B after mid-flight switch", async () => {
    let resolveA!: (res: Response,) => void;
    let resolveB!: (res: Response,) => void;
    handler = async (url,) => {
      if (url.includes("/licensing/history",)) { return Response.json([],); }
      return new Promise<Response>((resolve,) => {
        if (url.includes("actor-1",)) { resolveA = resolve; }
        else { resolveB = resolve; }
      },);
    };

    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    ctx.setActorId("actor-2",);
    resolveA(new Response("{}", { status: 404, },),);
    await flush();
    expect(ctx.licenseLoading,).toBe(true,);
    expect(ctx.license,).toBeNull();
    resolveB(Response.json({ ...sampleLicensing, id: "lic-2", actor_id: "actor-2", license_type: "proprietary", },),);
    await flush();
    expect(ctx.license?.id,).toBe("lic-2",);
    expect(ctx.licenseForm.license_type,).toBe("proprietary",);
    expect(ctx.licenseLoading,).toBe(false,);
    expect(ctx.licenseError,).toBe("",);
    expect(ctx.licenseDirty,).toBe(false,);
  });
},);

describeOrSkip("actorLicensing.save", () => {
  test("no-op without actor id", async () => {
    const ctx = baseCtx();
    await ctx.save();
    expect(calls,).toHaveLength(0,);
  });

  test("POSTs the form and reloads on 200", async () => {
    handler = async (_url: string, opts?: RequestInit,) => {
      if (opts?.method === "POST") { return Response.json({ id: "lic-1", updated: true, }, { status: 200, },); }
      return Response.json({
        id: "lic-1",
        actor_id: "actor-1",
        license_type: "cc0",
        custom_license_text: null,
        attribution: null,
        allow_derivatives: 1,
        allow_commercial: 1,
        share_alike: 0,
        created_at: "",
        updated_at: "",
      },);
    };

    const ctx = baseCtx();
    ctx._licActorId = "actor-1";
    ctx.licenseForm.license_type = "cc0";
    ctx.licenseForm.allow_commercial = true;
    ctx.licenseDirty = true;
    await ctx.save();
    expect(calls.some((c,) => c.opts.method === "POST" && c.url === "/api/v1/actors/actor-1/licensing"),).toBe(true,);
    expect(ctx.licenseDirty,).toBe(false,);
  });

  test("captures server message on non-200", async () => {
    handler = async () => Response.json({ message: "denied", }, { status: 403, },);
    const ctx = baseCtx();
    ctx._licActorId = "actor-1";
    await ctx.save();
    expect(ctx.licenseError,).toBe("denied",);
    expect(ctx.licenseSaving,).toBe(false,);
  });

  test("records generic error on network failure", async () => {
    handler = async () => {
      throw new Error("net",);
    };

    const ctx = baseCtx();
    ctx._licActorId = "actor-1";
    await ctx.save();
    expect(ctx.licenseError,).toBeTruthy();
  });
},);

describeOrSkip("actorLicensing.remove", () => {
  test("DELETEs and clears license on 200", async () => {
    handler = async () => Response.json({ ok: true, },);
    const ctx = baseCtx();
    ctx._licActorId = "actor-1";
    ctx.license = {
      id: "lic-1",
      actor_id: "actor-1",
      license_type: "cc0",
      custom_license_text: null,
      attribution: null,
      allow_derivatives: 1,
      allow_commercial: 1,
      share_alike: 0,
      created_at: "",
      updated_at: "",
    };

    await ctx.remove();
    expect(calls.some((c,) => c.opts.method === "DELETE" && c.url === "/api/v1/actors/actor-1/licensing"),).toBe(true,);
    expect(ctx.license,).toBeNull();
    expect(ctx.licenseDirty,).toBe(false,);
  });

  test("captures error on non-200", async () => {
    handler = async () => Response.json({}, { status: 500, },);
    const ctx = baseCtx();
    ctx._licActorId = "actor-1";
    await ctx.remove();
    expect(ctx.licenseError,).toBeTruthy();
  });

  test("no-op without actor id", async () => {
    const ctx = baseCtx();
    await ctx.remove();
    expect(calls,).toHaveLength(0,);
  });
},);

describeOrSkip("actorLicensing.describeLicense", () => {
  test("returns human label for known codes", () => {
    const ctx = baseCtx();
    expect(ctx.describeLicense("cc_by_nc_sa",),).toBe("CC BY-NC-SA",);
    expect(ctx.describeLicense("cc0",),).toBe("CC0 (Public Domain)",);
  });

  test("falls back to the raw code", () => {
    const ctx = baseCtx();
    expect(ctx.describeLicense("unknown_xyz",),).toBe("unknown_xyz",);
  });
},);

describeOrSkip("LICENSE_TYPES export", () => {
  test("includes every enum value", () => {
    expect(LICENSE_TYPES.includes("cc0",),).toBe(true,);
    expect(LICENSE_TYPES.includes("cc_by_nc_sa",),).toBe(true,);
    expect(LICENSE_TYPES.includes("proprietary",),).toBe(true,);
    expect(LICENSE_TYPES.includes("custom",),).toBe(true,);
  });
},);

describeOrSkip("actorLicensingFactory", () => {
  test("returns a fresh state bound to the given actor", async () => {
    handler = async () =>
      Response.json({
        id: "lic-1",
        actor_id: "actor-1",
        license_type: "cc0",
        custom_license_text: null,
        attribution: null,
        allow_derivatives: 1,
        allow_commercial: 1,
        share_alike: 0,
        created_at: "",
        updated_at: "",
      },);

    const state = actorLicensingFactory("actor-1",);
    await flush();
    expect(state._licActorId,).toBe("actor-1",);
    expect(state.license?.license_type,).toBe("cc0",);
  });

  test("factory instances do not share state across calls", async () => {
    const a = actorLicensingFactory("actor-a",);
    const b = actorLicensingFactory("actor-b",);
    expect(a,).not.toBe(b,);
    expect(a._licActorId,).toBe("actor-a",);
    expect(b._licActorId,).toBe("actor-b",);
  });

  // BUG-93b85cd: setActorId (and the async loads it fires) must run against
  // Alpine's reactive proxy, not the raw Object.create'd target — otherwise
  // the async continuations write license/licenseLoading off-proxy and the
  // panel stays frozen on 'Loading licensing…'.
  test("routes async load writes through Alpine's reactive proxy", async () => {
    const writtenProps: PropertyKey[] = [];
    const realAlpine = (globalThis as Record<string, unknown>).Alpine;
    (globalThis as Record<string, unknown>).Alpine = {
      reactive: <T,>(value: T,): T =>
        new Proxy(value as object, {
          set(target, prop, next,) {
            writtenProps.push(prop,);
            (target as Record<PropertyKey, unknown>)[prop] = next;
            return true;
          },
        },) as T,
    };

    handler = async () =>
      Response.json({
        id: "lic-2",
        actor_id: "actor-proxy",
        license_type: "cc0",
        custom_license_text: null,
        attribution: null,
        allow_derivatives: 1,
        allow_commercial: 1,
        share_alike: 0,
        created_at: "",
        updated_at: "",
      },);

    try {
      const state = actorLicensingFactory("actor-proxy",);
      await flush();
      expect(state._licActorId,).toBe("actor-proxy",);
      expect(state.license?.license_type,).toBe("cc0",);
      expect(writtenProps,).toContain("license",);
      expect(writtenProps,).toContain("licenseLoading",);
    } finally {
      (globalThis as Record<string, unknown>).Alpine = realAlpine;
    }
  });
},);

describeOrSkip("actorLicensing.loadLicenseHistory", () => {
  test("populates history on 200 and clears on failure", async () => {
    const ctx = baseCtx();
    handler = async () =>
      Response.json([
        {
          id: "h-1",
          license_type: "removed",
          attribution: null,
          changed_by: "owner",
          created_at: "2026-01-02T00:00:00.000Z",
        },
      ],);

    ctx.setActorId("actor-1",);
    await flush();
    expect(ctx.licenseHistory.length,).toBeGreaterThanOrEqual(1,);
    expect(ctx.licenseHistory[0]?.license_type,).toBe("removed",);

    handler = async () => Response.json({}, { status: 500, },);
    ctx.licenseDirty = true;
    ctx.setActorId("actor-2",);
    await flush();
    expect(ctx.licenseHistory,).toEqual([],);
  });
},);
