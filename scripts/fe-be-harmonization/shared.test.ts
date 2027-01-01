// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Candidate-selection tests for FE-BE path matching: a literal route must win
 * over a less-specific `:param`/wildcard route, while a call that matches only
 * a wildcard route must keep its existing method/query findings.
 */

import { describe, expect, test, } from "bun:test";
import {
  type BeRoute,
  mostSpecificRoutes,
  routeSpecificity,
  samePath,
  selectBeRoute,
} from "./shared";

function route(fields: Pick<BeRoute, "method" | "path"> & Partial<BeRoute>,): BeRoute {
  return {
    method: fields.method,
    path: fields.path,
    raw: fields.path,
    file: fields.file ?? "fixture.ts",
    line: fields.line ?? 1,
    bodySchema: fields.bodySchema ?? null,
    querySchema: fields.querySchema ?? null,
  };
}

describe("routeSpecificity", () => {
  test("counts literal, :param, and * segments", () => {
    expect(routeSpecificity("/chats/:id/link-preview",),).toEqual({
      literals: 2,
      params: 1,
      wildcards: 0,
    },);
    expect(routeSpecificity("/chats/:id/*",),).toEqual({
      literals: 1,
      params: 1,
      wildcards: 1,
    },);
  });

  test("prefers a named param over a wildcard segment", () => {
    const named = route({ method: "GET", path: "/chats/:id/:param", },);
    const wildcard = route({ method: "GET", path: "/chats/:id/*", },);
    expect(mostSpecificRoutes([wildcard, named,],),).toEqual([named,],);
  });
});

describe("selectBeRoute", () => {
  test("positive: literal link-preview route beats the /chats/:id/:param wildcard", () => {
    const be = [
      route({
        method: "GET",
        path: "/chats/:id/:param",
        file: "src/routes/gm-notes/shared.ts",
        line: 80,
        querySchema: "PaginationQuery",
      },),
      route({
        method: "GET",
        path: "/chats/:id/link-preview",
        file: "src/routes/link-previews.ts",
        line: 27,
        querySchema: "tPreviewQuery",
      },),
    ];
    const same = be.filter((r,) => samePath(r.path, "/chats/:param/link-preview",));
    const selected = selectBeRoute(same, "GET",);
    expect(selected.methodMismatch,).toBe(false,);
    expect(selected.route.file,).toBe("src/routes/link-previews.ts",);
    expect(selected.route.querySchema,).toBe("tPreviewQuery",);
  });

  test("negative: wildcard-only match keeps its query schema (unknown key still reported)", () => {
    const be = [
      route({
        method: "GET",
        path: "/chats/:id/:param",
        querySchema: "PaginationQuery",
      },),
    ];
    const same = be.filter((r,) => samePath(r.path, "/chats/:param/only-wildcard",));
    const selected = selectBeRoute(same, "GET",);
    expect(selected.methodMismatch,).toBe(false,);
    expect(selected.route.querySchema,).toBe("PaginationQuery",);
  });

  test("negative: wildcard-only method mismatch is still reported", () => {
    const be = [
      route({
        method: "POST",
        path: "/chats/:id/:param",
        bodySchema: "CreateThingBody",
      },),
    ];
    const same = be.filter((r,) => samePath(r.path, "/chats/:param/only-wildcard",));
    const selected = selectBeRoute(same, "GET",);
    expect(selected.methodMismatch,).toBe(true,);
  });

  test("negative: a method present on no samePath route still reports mismatch", () => {
    const be = [
      route({ method: "GET", path: "/chats/:id/link-preview", },),
      route({ method: "POST", path: "/chats/:id/:param", },),
    ];
    const same = be.filter((r,) => samePath(r.path, "/chats/:param/link-preview",));
    expect(selectBeRoute(same, "DELETE",).methodMismatch,).toBe(true,);
    expect(selectBeRoute(same, "POST",).methodMismatch,).toBe(false,);
    expect(selectBeRoute(same, "POST",).route.path,).toBe("/chats/:id/:param",);
  });

  test("negative: path with no samePath route remains FE-no-BE", () => {
    const be = [route({ method: "GET", path: "/chats/:id/:param", },),];
    expect(be.filter((r,) => samePath(r.path, "/chats/:param/extra/segment",)),).toEqual([],);
  });
});
