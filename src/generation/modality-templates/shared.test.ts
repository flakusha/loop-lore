// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the shared modality-template machinery (FEAT-065):
 * profile matching precedence and `{{variable}}` substitution.
 */
import { describe, expect, test, } from "bun:test";
import {
  detailVerbosity,
  matchModalityProfile,
  pickModalityTemplate,
  resolveModalityTemplate,
} from "./shared";

interface FakeProfile {
  id: string;
}

const REGISTRY = {
  profiles: {
    alpha: { id: "alpha", } as FakeProfile,
    beta: { id: "beta", } as FakeProfile,
  },
  defaultProfileId: "beta",
  modelMatching: [
    { pattern: "first", profileId: "alpha", },
    { pattern: "second", profileId: "beta", },
  ],
};

describe("matchModalityProfile", () => {
  test("explicit profileId wins over modelName matching", () => {
    const profile = matchModalityProfile(REGISTRY, { profileId: "alpha", modelName: "second-model", },);
    expect(profile.id,).toBe("alpha",);
  });

  test("modelName pattern matches case-insensitively, first match wins", () => {
    expect(matchModalityProfile(REGISTRY, { modelName: "A-FIRST-Model", },).id,).toBe("alpha",);
    expect(matchModalityProfile(REGISTRY, { modelName: "x-second-y", },).id,).toBe("beta",);
  });

  test("unknown modelName falls through to the default profile", () => {
    expect(matchModalityProfile(REGISTRY, { modelName: "mystery", },).id,).toBe("beta",);
  });

  test("unknown explicit profileId falls through to the default profile", () => {
    expect(matchModalityProfile(REGISTRY, { profileId: "ghost", },).id,).toBe("beta",);
  });

  test("no options resolves the default profile", () => {
    expect(matchModalityProfile(REGISTRY, {},).id,).toBe("beta",);
  });

  test("tie between two matching patterns resolves to the first rule", () => {
    const registry = {
      ...REGISTRY,
      modelMatching: [
        { pattern: "model", profileId: "alpha", },
        { pattern: "special", profileId: "beta", },
      ],
    };

    expect(matchModalityProfile(registry, { modelName: "special-model", },).id,).toBe("alpha",);
  });

  test("empty modelMatching list falls through to the default profile", () => {
    const registry = { ...REGISTRY, modelMatching: [], };
    expect(matchModalityProfile(registry, { modelName: "first-model", },).id,).toBe("beta",);
  });
});

type DetailLevel = "instant" | "balanced" | "detailed";

const TEMPLATES: Record<DetailLevel, string> = {
  instant: "short body",
  balanced: "balanced body",
  detailed: "detailed body",
};

describe("pickModalityTemplate", () => {
  test.each(
    [
      ["instant", "short body",],
      ["balanced", "balanced body",],
      ["detailed", "detailed body",],
    ] as const,
  )("picks the requested %s body", (detail, expected,) => {
    expect(pickModalityTemplate(TEMPLATES, detail,),).toBe(expected,);
  },);

  test("unknown detail level falls back to the balanced body", () => {
    expect(pickModalityTemplate(TEMPLATES, "ultra" as DetailLevel,),).toBe("balanced body",);
  });

  test("absent requested body falls back to balanced; empty string is kept", () => {
    const partial = { balanced: "balanced body", } as Record<DetailLevel, string>;
    expect(pickModalityTemplate(partial, "detailed",),).toBe("balanced body",);
    expect(pickModalityTemplate({ ...TEMPLATES, detailed: "", }, "detailed",),).toBe("",);
  });

  test("explicit override wins, including an empty override", () => {
    expect(pickModalityTemplate(TEMPLATES, "instant", "override body",),).toBe("override body",);
    expect(pickModalityTemplate(TEMPLATES, "instant", "",),).toBe("",);
  });

  test("missing requested and balanced bodies return undefined", () => {
    const empty = {} as Record<DetailLevel, string>;
    expect(pickModalityTemplate(empty, "detailed",),).toBeUndefined();
  });
});

describe("detailVerbosity", () => {
  test.each([
    ["instant", "short",],
    ["balanced", "concise",],
    ["detailed", "detailed",],
    ["", "detailed",],
    ["ultra", "detailed",],
    ["Instant", "detailed",],
  ],)("maps %s to %s", (detail, expected,) => {
    expect(detailVerbosity(detail,),).toBe(expected,);
  },);
});

describe("resolveModalityTemplate", () => {
  test("substitutes every provided variable", () => {
    const out = resolveModalityTemplate("{{a}} then {{b}}", { a: "one", b: "two", },);
    expect(out,).toBe("one then two",);
  });

  test("repeated tokens are all replaced", () => {
    const out = resolveModalityTemplate("{{x}} {{x}} {{x}}", { x: "y", },);
    expect(out,).toBe("y y y",);
  });

  test("unknown tokens are left verbatim (applySimpleTemplate contract)", () => {
    const out = resolveModalityTemplate("known {{a}}, unknown {{nope}}", { a: "1", },);
    expect(out,).toBe("known 1, unknown {{nope}}",);
  });

  test("empty vars map leaves the body untouched", () => {
    expect(resolveModalityTemplate("{{a}}", {},),).toBe("{{a}}",);
  });

  test("replacement values with $ patterns are not re-interpreted", () => {
    const out = resolveModalityTemplate("{{a}}", { a: "$&$`$'", },);
    expect(out,).toBe("$&$`$'",);
  });
});
