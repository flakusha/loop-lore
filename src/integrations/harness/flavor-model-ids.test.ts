// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure validator tests: every shipped flavor, cross-flavor opencode ids,
 * openclaw's absent model surface and failed enumeration. No adapters spawned.
 */
import { describe, expect, it, } from "bun:test";
import { HARNESS_FLAVORS, } from "../../config/schema/harness";
import { type ModelForFlavorVerdict, validateModelForFlavor, } from "./flavor-model-ids";

/** Narrow a denied verdict to its reason; tests assert the reason explicitly. */
function denialReason(verdict: ModelForFlavorVerdict,): string {
  if (verdict.ok) { throw new Error("expected a denial verdict",); }
  return verdict.reason;
}

describe("validateModelForFlavor", () => {
  it("accepts a live advertised id for every flavor with a model surface", () => {
    for (const flavor of HARNESS_FLAVORS) {
      if (flavor === "openclaw") { continue; }
      expect(validateModelForFlavor(flavor, "provider/model", ["provider/model",],),).toEqual({ ok: true, },);
    }
  });

  it("fails closed on an unadvertised id for every shipped flavor", () => {
    for (const flavor of HARNESS_FLAVORS) {
      expect(
        denialReason(validateModelForFlavor(flavor, "provider/ghost", ["provider/model",],),),
      ).toBe(flavor === "openclaw" ? "model_surface_unavailable" : "model_not_advertised",);
    }
  });

  it("accepts an opencode/... id only when that flavor advertised it", () => {
    const id = "opencode/model";
    expect(validateModelForFlavor("opencode", id, [id,],),).toEqual({ ok: true, },);
    expect(denialReason(validateModelForFlavor("opencode", id, [],),),).toBe("model_not_advertised",);
    expect(denialReason(validateModelForFlavor("codex", id, ["codex/model",],),),).toBe("model_not_advertised",);
  });

  it("rejects every explicit model for openclaw even when an id is listed", () => {
    expect(
      denialReason(validateModelForFlavor("openclaw", "provider/model", ["provider/model",],),),
    ).toBe("model_surface_unavailable",);
  });

  it("fails closed on failed enumeration, an empty listing and an unknown flavor", () => {
    expect(denialReason(validateModelForFlavor("opencode", "provider/model", null,),),)
      .toBe("model_not_advertised",);

    expect(denialReason(validateModelForFlavor("codex", "provider/model", [],),),).toBe("model_not_advertised",);
    expect(denialReason(validateModelForFlavor("muse", "provider/model", ["provider/model",],),),)
      .toBe("flavor_unsupported",);
  });
});
