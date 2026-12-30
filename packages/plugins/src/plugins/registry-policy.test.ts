// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin route-path policy (BUG-fix-plugins-define-plugin-route-matching-semantics).
 *
 * Plugin routes are matched by exact normalized path, so two things must be
 * true: `/widget/` and `/widget` are the same route, and a `:param` path is
 * rejected at registration instead of silently never matching.
 *
 * RESOURCE CONTRACT (parallel-safe): pure path predicates — no registry
 * singleton mutation, no DB, no port, no file.
 */
import { describe, expect, test, } from "bun:test";
import {
  assertCommunityRouteAccess,
  assertPluginCanRegister,
  assertPluginRoutePath,
  isWriteAuthorityAllowed,
  normalizePluginRoutePath,
  PLUGIN_ORIGIN_CAPABILITIES,
  PLUGIN_ORIGIN_WRITE_AUTHORITY,
  PluginTrustRefusal,
} from "./registry-policy";
import type { LoadedPlugin, PluginCapability, PluginOrigin, RouteDefinition, WriteAuthority, } from "./types";

describe("normalizePluginRoutePath", () => {
  test("collapses a trailing slash", () => {
    expect(normalizePluginRoutePath("/widget/",),).toBe("/widget",);
    expect(normalizePluginRoutePath("/api/plugins/w/",),).toBe("/api/plugins/w",);
  });

  test("leaves an already-normalized path alone", () => {
    expect(normalizePluginRoutePath("/widget",),).toBe("/widget",);
    expect(normalizePluginRoutePath("/widget/sub",),).toBe("/widget/sub",);
  });

  test("preserves the root path", () => {
    // `/` is one character, not a trailing slash to strip.
    expect(normalizePluginRoutePath("/",),).toBe("/",);
  });

  test("is idempotent", () => {
    const once = normalizePluginRoutePath("/widget/",);

    expect(normalizePluginRoutePath(once,),).toBe(once,);
  });
});

describe("assertPluginRoutePath", () => {
  test("accepts a path without parameters", () => {
    expect(() => assertPluginRoutePath("demo", "/widget",)).not.toThrow();
    expect(() => assertPluginRoutePath("demo", "/widget/sub",)).not.toThrow();
    expect(() => assertPluginRoutePath("demo", "/",)).not.toThrow();
  });

  test("rejects a :param segment, naming the plugin and the path", () => {
    expect(() => assertPluginRoutePath("demo", "/widget/:id",)).toThrow(/"demo"/,);
    expect(() => assertPluginRoutePath("demo", "/widget/:id",)).toThrow("/widget/:id",);

    let message = "";
    try {
      assertPluginRoutePath("demo", "/:tenant/widget",);
    } catch (error) {
      message = (error as Error).message;
    }

    // The error has to tell the plugin author what to do instead.
    expect(message,).toContain("query string",);
  });

  test("only a segment-initial colon counts (exact-match semantics)", () => {
    // `a:b` is an ordinary path segment at match time, not a URL parameter.
    expect(() => assertPluginRoutePath("demo", "/widget/a:b",)).not.toThrow();
    expect(() => assertPluginRoutePath("demo", "/widget/:id/sub",)).toThrow(/:param/,);
  });
});

/** Minimal loaded-plugin fixture; route policy reads `origin` only. */
function loaded(origin: PluginOrigin,): LoadedPlugin {
  return {
    origin,
    directory: "/plugins/demo",
    manifest: { name: "demo", version: "1.0.0", description: "", author: "", },
  };
}

/** Minimal route fixture; route policy never invokes the handler. */
function route(overrides: Partial<RouteDefinition> = {},): RouteDefinition {
  return { method: "GET", path: "/widget", handler: async () => new Response(null,), ...overrides, };
}

/** Capture the refusal thrown by a policy assertion. */
function refusal(fn: () => void,): PluginTrustRefusal {
  try {
    fn();
  } catch (error) {
    expect(error,).toBeInstanceOf(PluginTrustRefusal,);
    return error as PluginTrustRefusal;
  }

  throw new Error("expected PluginTrustRefusal",);
}

describe("origin capability and write-authority policy", () => {
  test("PLUGIN_ORIGIN_CAPABILITIES pins the exact extension points per origin", () => {
    expect(PLUGIN_ORIGIN_CAPABILITIES.core,).toEqual([
      "routes",
      "tools",
      "agentRoles",
      "uiComponents",
      "eventHandlers",
      "migrations",
      "promptInterceptors",
    ],);

    expect(PLUGIN_ORIGIN_CAPABILITIES.community,).toEqual([
      "routes",
      "tools",
      "agentRoles",
      "uiComponents",
      "eventHandlers",
    ],);

    expect(PLUGIN_ORIGIN_CAPABILITIES.local,).toEqual([
      "routes",
      "tools",
      "agentRoles",
      "uiComponents",
      "eventHandlers",
      "migrations",
      "promptInterceptors",
    ],);
  });

  test("PLUGIN_ORIGIN_WRITE_AUTHORITY caps community at create-update", () => {
    expect(PLUGIN_ORIGIN_WRITE_AUTHORITY,).toEqual({ core: "delete", community: "create-update", local: "delete", },);
  });

  test("isWriteAuthorityAllowed implements the AUTHORITY_RANK ladder", () => {
    const expected: readonly [PluginOrigin, WriteAuthority, boolean,][] = [
      ["core", "read", true,],
      ["core", "create-update", true,],
      ["core", "delete", true,],
      ["community", "read", true,],
      ["community", "create-update", true,],
      ["community", "delete", false,],
      ["local", "read", true,],
      ["local", "create-update", true,],
      ["local", "delete", true,],
    ];

    for (const [origin, authority, allowed,] of expected) {
      expect(isWriteAuthorityAllowed(origin, authority,),).toBe(allowed,);
    }
  });
});

describe("assertCommunityRouteAccess", () => {
  test("community route with neither requiresAuth nor permissions is refused", () => {
    const plugins = new Map([["demo", loaded("community",),],],);
    const err = refusal(() => assertCommunityRouteAccess(plugins, "demo", [route({ path: "/widget/", },),],));
    expect(err.reason,).toBe("public-route",);
    expect(err.pluginName,).toBe("demo",);
    expect(err.origin,).toBe("community",);
    expect(err.route,).toBe("GET /widget",);
    expect(err.message,).toBe('Plugin "demo" (community) route GET /widget must declare requiresAuth or permissions',);
  });

  test("requiresAuth or non-empty permissions satisfies a community route", () => {
    const plugins = new Map([["demo", loaded("community",),],],);
    expect(() => assertCommunityRouteAccess(plugins, "demo", [route({ requiresAuth: true, },),],)).not.toThrow();

    expect(() => assertCommunityRouteAccess(plugins, "demo", [route({ permissions: ["admin",], },),],)).not.toThrow();
  });

  test("empty permissions do not satisfy a community route", () => {
    const plugins = new Map([["demo", loaded("community",),],],);
    const err = refusal(() => assertCommunityRouteAccess(plugins, "demo", [route({ permissions: [], },),],));

    expect(err.reason,).toBe("public-route",);
  });

  test("the first offending route is named when several are registered", () => {
    const plugins = new Map([["demo", loaded("community",),],],);
    const err = refusal(() =>
      assertCommunityRouteAccess(plugins, "demo", [
        route({ method: "POST", path: "/safe", requiresAuth: true, },),
        route({ method: "DELETE", path: "/unsafe/", },),
      ],)
    );

    expect(err.route,).toBe("DELETE /unsafe",);
  });

  test("core, local and unregistered plugins keep public-by-default routes", () => {
    const plugins = new Map([["core-plugin", loaded("core",),], ["local-plugin", loaded("local",),],],);

    expect(() => assertCommunityRouteAccess(plugins, "core-plugin", [route(),],)).not.toThrow();
    expect(() => assertCommunityRouteAccess(plugins, "local-plugin", [route(),],)).not.toThrow();
    expect(() => assertCommunityRouteAccess(plugins, "missing", [route(),],)).not.toThrow();
  });
});

describe("assertPluginCanRegister", () => {
  test("core and local may register every capability", () => {
    const plugins = new Map([["core-plugin", loaded("core",),], ["local-plugin", loaded("local",),],],);

    const capabilities: readonly PluginCapability[] = [
      "routes",
      "tools",
      "agentRoles",
      "uiComponents",
      "eventHandlers",
      "migrations",
      "promptInterceptors",
    ];

    for (const capability of capabilities) {
      expect(() => assertPluginCanRegister(plugins, "core-plugin", capability,)).not.toThrow();
      expect(() => assertPluginCanRegister(plugins, "local-plugin", capability,)).not.toThrow();
    }

    // The built-in core identity is allowed even without a loaded-plugin entry.
    expect(() => assertPluginCanRegister(new Map(), "core", "migrations",)).not.toThrow();
  });

  test("community is denied migrations and promptInterceptors", () => {
    const plugins = new Map([["demo", loaded("community",),],],);
    for (const capability of ["routes", "tools", "agentRoles", "uiComponents", "eventHandlers",] as const) {
      expect(() => assertPluginCanRegister(plugins, "demo", capability,)).not.toThrow();
    }

    for (const capability of ["migrations", "promptInterceptors",] as const) {
      const err = refusal(() => assertPluginCanRegister(plugins, "demo", capability,));
      expect(err.reason,).toBe("capability",);
      expect(err.pluginName,).toBe("demo",);
      expect(err.origin,).toBe("community",);
      expect(err.capability,).toBe(capability,);
      expect(err.message,).toBe(`Plugin "demo" (community) cannot register ${capability}`,);
    }
  });

  test("an unregistered plugin name other than core is a plain Error", () => {
    let message = "";
    try {
      assertPluginCanRegister(new Map(), "ghost", "routes",);
    } catch (error) {
      expect(error,).not.toBeInstanceOf(PluginTrustRefusal,);
      message = (error as Error).message;
    }

    expect(message,).toBe('Cannot register routes for unregistered plugin "ghost"',);
  });
});
