// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildStaticPageViewModel, } from "./static-page";

describe("buildStaticPageViewModel", () => {
  test("capitalizes the view name into the layout title", () => {
    expect(buildStaticPageViewModel({ viewName: "blog", },),).toEqual({ viewName: "blog", title: "Blog", },);
    expect(buildStaticPageViewModel({ viewName: "age-gate", },),).toEqual({
      viewName: "age-gate",
      title: "Age-gate",
    },);
  });

  test("the index view has no title", () => {
    expect(buildStaticPageViewModel({ viewName: "index", },),).toEqual({ viewName: "index", title: null, },);
  });
});
