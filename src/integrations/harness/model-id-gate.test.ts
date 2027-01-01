// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Pure compatibility-gate tests: no process, no network, no shared state. */
import { describe, expect, it, } from "bun:test";
import { HARNESS_FLAVORS, } from "../../config/schema/harness";
import { checkHarnessModelPin, } from "./model-id-gate";

describe("checkHarnessModelPin", () => {
  it("rejects an opencode Zen id for every non-opencode flavor, even when advertised", () => {
    for (const flavor of HARNESS_FLAVORS) {
      if (flavor === "opencode") { continue; }
      const verdict = checkHarnessModelPin({
        model: "opencode/hy4-flash-free",
        flavor,
        advertisedModelIds: ["opencode/hy4-flash-free", "local/model",],
      },);

      expect(verdict.ok,).toBe(false,);
      if (verdict.ok) { continue; }
      expect(verdict.code,).toBe("model_flavor_mismatch",);
      expect(verdict.reason,).toContain("opencode/hy4-flash-free",);
      expect(verdict.reason,).toContain(flavor,);
    }
  });

  it("accepts an opencode id only when the opencode session advertised it", () => {
    const advertised = ["opencode/hy4-flash-free", "opencode/other",];
    expect(checkHarnessModelPin({
      model: "opencode/hy4-flash-free",
      flavor: "opencode",
      advertisedModelIds: advertised,
    },),).toEqual({ ok: true, },);

    const verdict = checkHarnessModelPin({
      model: "opencode/gone-free",
      flavor: "opencode",
      advertisedModelIds: advertised,
    },);

    expect(verdict.ok,).toBe(false,);
    if (verdict.ok) { throw new Error("expected an unadvertised pin to be refused",); }
    expect(verdict.code,).toBe("model_not_advertised",);
    expect(verdict.reason,).toContain("session/new",);
  });

  it("keeps a non-opencode flavor's advertised id and the openclaw no-op surface", () => {
    expect(checkHarnessModelPin({
      model: "codex/gpt-5",
      flavor: "codex",
      advertisedModelIds: ["codex/gpt-5",],
    },),).toEqual({ ok: true, },);

    // openclaw advertises no models and switches none; an empty list keeps the
    // existing no-op semantics instead of failing every configured tier.
    expect(checkHarnessModelPin({
      model: "gateway/model",
      flavor: "openclaw",
      advertisedModelIds: [],
    },),).toEqual({ ok: true, },);
  });
});
