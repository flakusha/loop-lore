// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests for backend route collection: entity-route factory
 * expansion (helper-configured registrations must resolve like inline ones,
 * while unregistered methods still classify as blocking) and registration-file
 * discovery (files the filename regex skips are still scanned).
 */

import { describe, expect, test, } from "bun:test";
import path from "node:path";
import { expandEntityFactories, isBeFile, literalBeRoutes, routeConsts, scanBe, } from "./be-routes";
import { type BeRoute, ROOT, samePath, } from "./shared";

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

describe("isBeFile", () => {
  const IMPORTS_ELYSIA = 'import { Elysia, t, } from "elysia";';

  test("content rule scans every non-test src file that imports Elysia", () => {
    expect(isBeFile("/repo/src/generation/controller-admin.ts", IMPORTS_ELYSIA,),).toBe(true,);
    expect(isBeFile("/repo/src/agent/api/tasks.ts", IMPORTS_ELYSIA,),).toBe(true,);
    expect(isBeFile("/repo/src/inference/routes.ts", IMPORTS_ELYSIA,),).toBe(true,);
    expect(isBeFile("/repo/src/generation/foo.test.ts", IMPORTS_ELYSIA,),).toBe(false,);
    expect(isBeFile("/repo/src/generation/foo.ts", "export const x = 1;",),).toBe(false,);
  });

  test("path rules are unchanged", () => {
    expect(isBeFile("/repo/src/routes/generation/compare.test.ts", "",),).toBe(true,);
    expect(isBeFile(path.join(ROOT, "src/elysia-app.ts",), "",),).toBe(true,);
    expect(isBeFile("/repo/src/age-gate/controller.ts", "",),).toBe(true,);
  });
});

describe("scanBe registration-file discovery", () => {
  test("finds the routes of files the filename regex skips", () => {
    const be = scanBe();

    // controller-admin.ts: the generation admin tail split out of controller.ts
    expect(methodsAt(be, "/generation/prompt",),).toEqual(["POST",],);
    expect(methodsAt(be, "/generation/test-connection",),).toEqual(["POST",],);
    expect(methodsAt(be, "/generation/quota-state",),).toEqual(["GET",],);
    expect(methodsAt(be, "/generation/quota/override",),).toEqual(["POST",],);
    expect(methodsAt(be, "/settings/backups/hashes",),).toEqual(["GET",],);
    expect(methodsAt(be, "/settings/backups/:id/restore",),).toEqual(["POST",],);

    // hand-named plugins: no route/controller filename at all
    expect(methodsAt(be, "/agent/tasks/create",),).toEqual(["POST",],);
    expect(methodsAt(be, "/agent/whoami",),).toEqual(["GET",],);
    expect(methodsAt(be, "/local-inference/manifest",),).toEqual(["GET",],);
    expect(methodsAt(be, "/integrations/manifest",),).toEqual(["GET",],);
  });

  test("no backend route comes from a test file outside /routes/", () => {
    const fromTests = scanBe().filter((r,) => r.file.endsWith(".test.ts",) && !r.file.includes("/routes/",));
    expect(fromTests.map((r,) => r.file),).toEqual([],);
  });
});
