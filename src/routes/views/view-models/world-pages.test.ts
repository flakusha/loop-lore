// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildWorldDetailViewModel, buildWorldEditViewModel, } from "./world-pages";

describe("buildWorldDetailViewModel", () => {
  test("carries worldId, the license verdict and the Details title", () => {
    expect(buildWorldDetailViewModel({ worldId: "w1", canEditLicense: true, },),).toEqual({
      worldId: "w1",
      canEditLicense: true,
      title: "World — Details",
    },);

    expect(buildWorldDetailViewModel({ worldId: "w1", canEditLicense: false, },).canEditLicense,).toBe(false,);
  });
});

describe("buildWorldEditViewModel", () => {
  test("carries the world id and the Edit World title", () => {
    expect(buildWorldEditViewModel({ worldId: "w1", },),).toEqual({ worldId: "w1", title: "Edit World", },);
  });
});
