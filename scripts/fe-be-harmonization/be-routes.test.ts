// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests for entity-route factory expansion: helper-configured
 * registrations (loreEntryConfig) must resolve like inline configs, while
 * unregistered methods still classify as blocking.
 */

import { describe, expect, test, } from "bun:test";
import { expandEntityFactories, literalBeRoutes, routeConsts, scanBe, } from "./be-routes";
import { type BeRoute, samePath, } from "./shared";

const MAP_GET_FIXTURE = [
  "const key = `${label(row.provider,)}\\u0000${decision}`;",
  "function collect(rows) {",
  "  const acc = new Map();",
  "  for (const row of rows) { const a = acc.get(key,); if (!a) { acc.set(key, 1,); } }",
  '  return new Elysia().get("/fixture/chain", () => "ok",);',
  "}",
].join("\n",);

const HELPER_FIXTURE = `
interface EntityConfig { parentPrefix: string; parentParam: string; entityPath: string; }
export function loreEntryConfig(args: { parentPrefix: string; parentParam: string; }): EntityConfig {
  return {
    parentPrefix: args.parentPrefix,
    parentParam: args.parentParam,
    entityPath: "lore-entries",
  };
}
export function actorLoreRoutes(opts: unknown, prefix = "/api") {
  return createEntityRoutes(
    loreEntryConfig({
      parentPrefix: "actors",
      parentParam: "actorId",
    }),
    opts,
    prefix,
  );
}
`;

const VARIABLE_FIXTURE = `
const entityConfig = {
  parentPrefix: "actors",
  parentParam: "actorId",
  entityPath: "memories",
};
export function actorMemoryRoutes(opts: unknown, prefix = "/api") {
  return createEntityRoutes(entityConfig as never, opts, prefix);
}
`;

function methodsAt(routes: BeRoute[], path: string,): string[] {
  return routes.filter((r,) => r.path === path).map((r,) => r.method);
}

/** Mirrors the checker's blocking classification for one FE call. */
function blockingFinding(method: string, fePath: string, be: BeRoute[],): string | null {
  const same = be.filter((r,) => samePath(r.path, fePath,));
  if (same.length === 0) { return "FE-no-BE"; }
  if (!same.some((r,) => r.method === method)) { return "method mismatch"; }
  return null;
}

describe("expandEntityFactories", () => {
  test("resolves helper-configured and variable-configured CRUD", () => {
    const helperRoutes: BeRoute[] = [];
    expandEntityFactories(HELPER_FIXTURE, "fixture.ts", helperRoutes,);
    expect(methodsAt(helperRoutes, "/actors/:actorId/lore-entries",),).toEqual(["GET", "POST",],);
    expect(methodsAt(helperRoutes, "/actors/:actorId/lore-entries/:entityId",),).toEqual([
      "GET",
      "PUT",
      "DELETE",
    ],);
    expect(methodsAt(helperRoutes, "/actors/:actorId/lore-entries/batch/delete",),).toEqual([
      "POST",
    ],);

    const variableRoutes: BeRoute[] = [];
    expandEntityFactories(VARIABLE_FIXTURE, "fixture.ts", variableRoutes,);
    expect(methodsAt(variableRoutes, "/actors/:actorId/memories",),).toEqual(["GET", "POST",],);
    expect(methodsAt(variableRoutes, "/actors/:actorId/memories/batch/delete",),).toEqual([
      "POST",
    ],);
  });

  test("negative control: method the factory does not register still blocks", () => {
    const routes: BeRoute[] = [];
    expandEntityFactories(HELPER_FIXTURE, "fixture.ts", routes,);
    expect(blockingFinding("POST", "/actors/:param/lore-entries", routes,),).toBeNull();
    expect(blockingFinding("PATCH", "/actors/:param/lore-entries", routes,),).toBe("method mismatch",);
    expect(blockingFinding("DELETE", "/actors/:param/lore-entries", routes,),).toBe("method mismatch",);
  });
});

describe("literalBeRoutes", () => {
  test("ignores Map.get(key) but keeps chained route registrations", () => {
    const consts = routeConsts(MAP_GET_FIXTURE, "/nonexistent", "/api",);
    const routes: BeRoute[] = [];
    literalBeRoutes(MAP_GET_FIXTURE, "fixture.ts", consts, routes,);
    expect(routes.map((r,) => `${r.method} ${r.path}`),).toEqual(["GET /fixture/chain",],);
  });
});

describe("scanBe", () => {
  test("lists factory-registered lore-entry CRUD routes", () => {
    const be = scanBe();
    expect(methodsAt(be, "/actors/:actorId/lore-entries",),).toEqual(["GET", "POST",],);
    expect(methodsAt(be, "/actors/:actorId/lore-entries/:entityId",),).toEqual(["GET", "PUT", "DELETE",],);
    expect(methodsAt(be, "/worlds/:worldId/lore-entries",),).toEqual(["GET", "POST",],);
    expect(methodsAt(be, "/worlds/:worldId/lore-entries/:entityId",),).toEqual(["GET", "PUT", "DELETE",],);
  });
});
