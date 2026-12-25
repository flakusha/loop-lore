// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { avatarCenterer, } from "./avatar-centerer";

describe("avatarCenterer", () => {
  test("anchors the host at the geometric center with the safe-pad variable", () => {
    const state = avatarCenterer({ innerWidth: 400, innerHeight: 540, },);

    expect(state.centerStyle,).toContain("position: absolute",);
    expect(state.centerStyle,).toContain("left: calc(50% + 0px)",);
    expect(state.centerStyle,).toContain("top: calc(50% + 0px)",);
    expect(state.centerStyle,).toContain("transform: translate(-50%, -50%)",);
    expect(state.centerStyle,).toContain("--avatar-safe-pad: 12px",);
  });

  test("never subtracts safe padding below the minimum viewport", () => {
    const state = avatarCenterer({ innerWidth: 300, innerHeight: 400, },);

    expect(state.centerStyle,).toContain("max-width: calc(100% - 0px)",);
    expect(state.centerStyle,).toContain("max-height: calc(100% - 0px)",);
  });

  test("scales padding with viewport slack on each axis", () => {
    const state = avatarCenterer({ innerWidth: 400, innerHeight: 540, },);

    expect(state.centerStyle,).toContain("max-width: calc(100% - 20px)",);
    expect(state.centerStyle,).toContain("max-height: calc(100% - 20px)",);
  });

  test("clamps padding to 12px per side independently", () => {
    const tall = avatarCenterer({ innerWidth: 1920, innerHeight: 1080, },);
    expect(tall.centerStyle,).toContain("max-width: calc(100% - 24px)",);
    expect(tall.centerStyle,).toContain("max-height: calc(100% - 24px)",);

    const wideShort = avatarCenterer({ innerWidth: 1920, innerHeight: 480, },);
    expect(wideShort.centerStyle,).toContain("max-width: calc(100% - 24px)",);
    expect(wideShort.centerStyle,).toContain("max-height: calc(100% - 0px)",);
  });

  test("recompute picks up new host dimensions", () => {
    const host = { innerWidth: 300, innerHeight: 400, };
    const state = avatarCenterer(host,);
    expect(state.centerStyle,).toContain("max-width: calc(100% - 0px)",);

    host.innerWidth = 400;
    host.innerHeight = 540;
    state.recompute();

    expect(state.centerStyle,).toContain("max-width: calc(100% - 20px)",);
    expect(state.centerStyle,).toContain("max-height: calc(100% - 20px)",);
  });
});
