// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for `validateOutfitFields`:
 * strict vs relaxed severity, catalog size cap, id/name/descriptor bounds,
 * default_outfit references, and duplicate ids.
 */
import { describe, expect, it, } from "bun:test";

import type {
  CanonicalCharacter,
  ValidationError,
  ValidationWarning,
} from "../spec";
import { validateOutfitFields, } from "./outfits";

const validOutfit = {
  id: "travel-gear",
  name: "Travel Gear",
  descriptor: "Sturdy traveling clothes",
};

function characterWith(overrides: Record<string, unknown>,): CanonicalCharacter {
  return {
    name: "Test",
    description: "Test desc",
    personality: "Test personality",
    appearance: "Test appearance",
    default_outfit: "travel-gear",
    outfits: [validOutfit,],
    ...overrides,
  } as unknown as CanonicalCharacter;
}

function run(
  character: CanonicalCharacter,
  mode?: "strict" | "relaxed",
): { errors: ValidationError[]; warnings: ValidationWarning[] } {
  const errors: ValidationError[] = [];
  const warnings: ValidationWarning[] = [];
  if (mode === undefined) {
    validateOutfitFields(character, errors, warnings,);
  } else {
    validateOutfitFields(character, errors, warnings, mode,);
  }

  return { errors, warnings, };
}

describe("validateOutfitFields — catalog shape", () => {
  it("accepts a valid catalog with no errors or warnings", () => {
    const { errors, warnings, } = run(characterWith({},),);
    expect(errors,).toEqual([],);
    expect(warnings,).toEqual([],);
  });

  it("rejects a missing catalog as a strict error", () => {
    const { errors, warnings, } = run(characterWith({ outfits: undefined, },),);
    expect(warnings,).toEqual([],);
    expect(errors,).toHaveLength(1,);
    expect(errors[0]?.field,).toBe("outfits",);
    expect(errors[0]?.code,).toBe("REQUIRED",);
  });

  it("rejects an empty catalog as a strict error", () => {
    const { errors, } = run(characterWith({ outfits: [], },),);
    expect(errors,).toHaveLength(1,);
    expect(errors[0]?.field,).toBe("outfits",);
    expect(errors[0]?.code,).toBe("REQUIRED",);
    expect(errors[0]?.value,).toEqual([],);
  });

  it("downgrades a missing catalog to a warning in relaxed mode", () => {
    const { errors, warnings, } = run(characterWith({ outfits: [], },), "relaxed",);
    expect(errors,).toEqual([],);
    expect(warnings,).toHaveLength(1,);
    expect(warnings[0]?.field,).toBe("outfits",);
    expect(warnings[0]?.code,).toBe("REQUIRED",);
  });

  it("accepts exactly 20 outfits", () => {
    const outfits = Array.from({ length: 20, }, (_, i,) => ({
      id: `o${i}`,
      name: `Outfit ${i}`,
      descriptor: "desc",
    }),);

    const { errors, } = run(characterWith({ outfits, default_outfit: "o0", },),);
    expect(errors,).toEqual([],);
  });

  it("rejects more than 20 outfits with MAX_ITEMS_EXCEEDED", () => {
    const outfits = Array.from({ length: 21, }, (_, i,) => ({
      id: `o${i}`,
      name: `Outfit ${i}`,
      descriptor: "desc",
    }),);

    const { errors, } = run(characterWith({ outfits, default_outfit: "o0", },),);
    expect(errors,).toHaveLength(1,);
    expect(errors[0]?.field,).toBe("outfits",);
    expect(errors[0]?.code,).toBe("MAX_ITEMS_EXCEEDED",);
    expect(errors[0]?.value,).toEqual(outfits,);
  });

  it("reports a non-object outfit entry as INVALID_TYPE and keeps validating siblings", () => {
    const { errors, } = run(characterWith({ outfits: [null, validOutfit,], },),);
    expect(errors,).toHaveLength(1,);
    expect(errors[0]?.field,).toBe("outfits[0]",);
    expect(errors[0]?.code,).toBe("INVALID_TYPE",);
    expect(errors[0]?.value,).toBe(null,);
  });
});

describe("validateOutfitFields — field bounds", () => {
  it("rejects an empty, whitespace, non-string, or over-long outfit id", () => {
    const invalidIds: unknown[] = ["", "   ", 42, "a".repeat(65,),];
    for (const id of invalidIds) {
      const outfits = [{ ...validOutfit, id, }, { ...validOutfit, id: "keep", },];
      const { errors, } = run(characterWith({ outfits, default_outfit: "keep", },),);
      expect(errors,).toHaveLength(1,);
      expect(errors[0]?.field,).toBe("outfits[0].id",);
      expect(errors[0]?.code,).toBe("INVALID_VALUE",);
      expect(errors[0]?.value,).toBe(id,);
    }
  });

  it("accepts a 64-character outfit id", () => {
    const id = "a".repeat(64,);
    const { errors, } = run(characterWith({ outfits: [{ ...validOutfit, id, },], default_outfit: id, },),);
    expect(errors,).toEqual([],);
  });

  it("rejects an empty, whitespace, non-string, or over-long outfit name", () => {
    const invalidNames: unknown[] = ["", "   ", 42, "n".repeat(65,),];
    for (const name of invalidNames) {
      const { errors, } = run(characterWith({ outfits: [{ ...validOutfit, name, },], },),);
      expect(errors,).toHaveLength(1,);
      expect(errors[0]?.field,).toBe("outfits[0].name",);
      expect(errors[0]?.code,).toBe("INVALID_VALUE",);
      expect(errors[0]?.value,).toBe(name,);
    }
  });

  it("accepts a 64-character outfit name", () => {
    const { errors, } = run(characterWith({ outfits: [{ ...validOutfit, name: "n".repeat(64,), },], },),);
    expect(errors,).toEqual([],);
  });

  it("rejects an empty, whitespace, non-string, or over-long descriptor", () => {
    const invalidDescriptors: unknown[] = ["", "   ", 42, "d".repeat(2001,),];
    for (const descriptor of invalidDescriptors) {
      const { errors, } = run(characterWith({ outfits: [{ ...validOutfit, descriptor, },], },),);
      expect(errors,).toHaveLength(1,);
      expect(errors[0]?.field,).toBe("outfits[0].descriptor",);
      expect(errors[0]?.code,).toBe("INVALID_VALUE",);
      expect(errors[0]?.value,).toBe(descriptor,);
    }
  });

  it("accepts a 2000-character descriptor", () => {
    const { errors, } = run(characterWith({ outfits: [{ ...validOutfit, descriptor: "d".repeat(2000,), },], },),);
    expect(errors,).toEqual([],);
  });
});

describe("validateOutfitFields — references and duplicates", () => {
  it("rejects a dangling default_outfit", () => {
    const { errors, } = run(characterWith({ default_outfit: "missing", },),);
    expect(errors,).toHaveLength(1,);
    expect(errors[0]?.field,).toBe("default_outfit",);
    expect(errors[0]?.code,).toBe("INVALID_REFERENCE",);
    expect(errors[0]?.value,).toBe("missing",);
  });

  it("rejects a missing or blank default_outfit as REQUIRED", () => {
    for (const value of [undefined, "", "   ",]) {
      const { errors, } = run(characterWith({ default_outfit: value, },),);
      expect(errors,).toHaveLength(1,);
      expect(errors[0]?.field,).toBe("default_outfit",);
      expect(errors[0]?.code,).toBe("REQUIRED",);
      expect(errors[0]?.value,).toBe(value,);
    }
  });

  it("rejects duplicate outfit ids", () => {
    const outfits = [validOutfit, { ...validOutfit, },];
    const { errors, } = run(characterWith({ outfits, },),);
    expect(errors,).toHaveLength(1,);
    expect(errors[0]?.field,).toBe("outfits",);
    expect(errors[0]?.code,).toBe("DUPLICATE_ID",);
    expect(errors[0]?.value,).toBe("travel-gear",);
  });

  it("collects relaxed-mode violations as warnings instead of errors", () => {
    const character = characterWith({
      outfits: [{ id: "", name: "", descriptor: "", },],
      default_outfit: "nope",
    },);

    const { errors, warnings, } = run(character, "relaxed",);
    expect(errors,).toEqual([],);
    expect(warnings.map((warning,) => warning.code),).toEqual([
      "INVALID_VALUE",
      "INVALID_VALUE",
      "INVALID_VALUE",
      "INVALID_REFERENCE",
    ],);
  });
});
