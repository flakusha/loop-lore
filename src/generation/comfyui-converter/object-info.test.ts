// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/object_info` snapshot accessors: real-shaped payload projection,
 * widget classification, dynamic-combo expansion, phantom splicing.
 *
 * Inline payloads mirror live ComfyUI `/object_info` entries (KSampler,
 * SaveImageAdvanced); integration cases read the pinned fixture
 * snapshot in `fixtures/object-info.json` with a fresh parse per test.
 *
 * Missing or null `input` on a live entry is tolerated: `snapshotOf`
 * guards the dereference and synthesizes empty input_order groups.
 */
import { describe, expect, it, } from "bun:test";
import { readFileSync, } from "node:fs";
import {
  dynamicComboOptions,
  inputSpec,
  isDynamicComboSpec,
  isWidgetSpec,
  lookupClass,
  orderedInputs,
  phantomWidgets,
  snapshotOf,
  splicePhantoms,
  unselectedDynamicBranchNames,
  widgetOrder,
} from "./object-info";
import type { ObjectInfoClass, ObjectInfoSnapshot, } from "./types";

/** Live-shaped entry: extra groups (hidden/output/display_name) are dropped by snapshotOf. */
const LIVE_KSAMPLER = {
  name: "KSampler",
  display_name: "KSampler",
  category: "sampling",
  output: ["LATENT",],
  output_name: ["LATENT",],
  input: {
    required: {
      model: ["MODEL",],
      seed: ["INT", { default: 0, min: 0, max: 9007199254740991, control_after_generate: true, },],
      steps: ["INT", { default: 20, min: 1, max: 10000, },],
      cfg: ["FLOAT", { default: 8.0, min: 0.0, max: 100.0, step: 0.1, },],
      sampler_name: [["euler", "euler_ancestral", "heun",],],
      scheduler: [["simple", "karras", "exponential",], { default: "simple", },],
      denoise: ["FLOAT", { default: 1.0, min: 0.0, max: 1.0, step: 0.01, },],
    },
    optional: {
      sigmas: ["SIGMAS",],
    },
    hidden: {
      prompt: "PROMPT",
      extra_pnginfo: "EXTRA_PNGINFO",
    },
  },
};

const DYN_SPEC: unknown[] = [
  "COMFY_DYNAMICCOMBO_V3",
  {
    options: [
      {
        key: "png",
        inputs: {
          required: {
            bit_depth: ["INT", { default: 8, },],
            compression: ["INT", { default: 6, },],
          },
        },
      },
      {
        key: "exr",
        inputs: {
          required: {
            bit_depth: ["INT", { default: 32, },],
            float_format: [["half", "float",],],
          },
          optional: {
            preview: ["BOOLEAN", { default: false, },],
          },
        },
      },
    ],
  },
];

const INFO: ObjectInfoClass = {
  input: {
    required: {
      model: ["MODEL",],
      seed: ["INT", { default: 0, },],
      steps: ["INT", { default: 20, },],
      format: DYN_SPEC,
    },
    optional: {
      latent: ["LATENT",],
      strength: ["FLOAT", { default: 1.0, },],
    },
  },
  input_order: {
    required: ["model", "seed", "steps", "format",],
    optional: ["latent", "strength",],
  },
};

function fixtureSnapshot(): ObjectInfoSnapshot {
  return JSON.parse(
    readFileSync("src/generation/comfyui-converter/fixtures/object-info.json", "utf8",),
  ) as ObjectInfoSnapshot;
}

describe("snapshotOf", () => {
  it("projects a real-shaped live payload and synthesizes input_order", () => {
    const snap = snapshotOf({ KSampler: LIVE_KSAMPLER, },);
    expect(Object.keys(snap,),).toEqual(["KSampler",],);
    const entry = snap.KSampler;
    expect(entry?.input_order,).toEqual({
      required: ["model", "seed", "steps", "cfg", "sampler_name", "scheduler", "denoise",],
      optional: ["sigmas",],
    },);

    expect(entry?.input?.required?.seed,).toEqual(LIVE_KSAMPLER.input.required.seed,);
    expect(entry?.input?.required?.sampler_name,).toEqual([["euler", "euler_ancestral", "heun",],],);
    expect(entry?.input,).not.toHaveProperty("hidden",);
    expect(entry,).not.toHaveProperty("display_name",);
  });

  it("keeps absent optional/required groups absent and orders them empty", () => {
    const snap = snapshotOf({
      OnlyRequired: { input: { required: { x: ["INT",], }, }, },
      OnlyOptional: { input: { optional: { y: ["STRING",], }, }, },
    },);

    const req = snap.OnlyRequired;
    expect(req?.input?.required,).toEqual({ x: ["INT",], },);
    expect(req?.input?.optional,).toBeUndefined();
    expect(req?.input_order,).toEqual({ required: ["x",], optional: [], },);
    const opt = snap.OnlyOptional;
    expect(opt?.input?.required,).toBeUndefined();
    expect(opt?.input_order,).toEqual({ required: [], optional: ["y",], },);
  });

  it("returns an empty snapshot for an empty payload", () => {
    expect(snapshotOf({},),).toEqual({},);
  });

  it("tolerates a live entry missing input entirely", () => {
    const snapshot = snapshotOf({ Foo: {}, } as never,);
    expect(snapshot.Foo?.input?.required,).toBeUndefined();
    expect(snapshot.Foo?.input?.optional,).toBeUndefined();
    expect(snapshot.Foo?.input_order,).toEqual({ required: [], optional: [], },);
  });

  it("tolerates null input and a null entry at the same dereference site", () => {
    expect(snapshotOf({ Foo: { input: null, }, } as never,).Foo?.input_order,).toEqual({
      required: [],
      optional: [],
    },);

    expect(snapshotOf({ Foo: null, } as never,).Foo?.input_order,).toEqual({ required: [], optional: [], },);
  });

  it("tolerates input = {} and optional-only input", () => {
    expect(snapshotOf({ Foo: { input: {}, }, },).Foo?.input_order,).toEqual({ required: [], optional: [], },);
    const optOnly = snapshotOf({ Foo: { input: { optional: { denoise: ["FLOAT",], }, }, }, },);
    expect(optOnly.Foo?.input?.required,).toBeUndefined();
    expect(optOnly.Foo?.input_order,).toEqual({ required: [], optional: ["denoise",], },);
  });
});

describe("lookupClass / orderedInputs / inputSpec", () => {
  it("looks up known classes and yields undefined (no throw) for unknown ones", () => {
    const snap: ObjectInfoSnapshot = { KSampler: INFO, };
    expect(lookupClass(snap, "KSampler",),).toBe(INFO,);
    expect(lookupClass(snap, "NoSuchNodeType",),).toBeUndefined();
    expect(lookupClass({}, "KSampler",),).toBeUndefined();
  });

  it("prefers input_order, then required-then-optional declaration order", () => {
    expect(orderedInputs(INFO,),).toEqual(["model", "seed", "steps", "format", "latent", "strength",],);
    const noOrder: ObjectInfoClass = {
      input: { required: { b: ["INT",], a: ["INT",], }, optional: { c: ["INT",], }, },
    };

    expect(orderedInputs(noOrder,),).toEqual(["b", "a", "c",],);
    const emptyOrder: ObjectInfoClass = { ...INFO, input_order: {}, };
    expect(orderedInputs(emptyOrder,),).toEqual(["model", "seed", "steps", "format", "latent", "strength",],);
  });

  it("returns [] for missing input groups", () => {
    expect(orderedInputs({},),).toEqual([],);
    expect(orderedInputs({ input: {}, },),).toEqual([],);
    expect(orderedInputs({ input_order: { required: [], optional: [], }, },),).toEqual([],);
  });

  it("resolves required over optional and undefined for undeclared names", () => {
    const clash: ObjectInfoClass = {
      input: { required: { x: ["INT",], }, optional: { x: ["STRING",], y: ["FLOAT",], }, },
    };

    expect(inputSpec(clash, "x",),).toEqual(["INT",],);
    expect(inputSpec(clash, "y",),).toEqual(["FLOAT",],);
    expect(inputSpec(clash, "missing",),).toBeUndefined();
    expect(inputSpec({}, "x",),).toBeUndefined();
  });
});

describe("isWidgetSpec", () => {
  it("classifies primitive tags and array-combo specs as widgets", () => {
    for (const tag of ["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO", "NUMBER",]) {
      expect(isWidgetSpec([tag,],),).toBe(true,);
    }

    expect(isWidgetSpec([["euler", "heun",],],),).toBe(true,);
    expect(isWidgetSpec(DYN_SPEC,),).toBe(true,);
  });

  it("classifies compound tags by their primitive components", () => {
    expect(isWidgetSpec(["COMBO,STRING",],),).toBe(true,);
    expect(isWidgetSpec(["FLOAT,NUMBER,ARRAY",],),).toBe(true,);
    expect(isWidgetSpec(["IMAGE,MASK",],),).toBe(false,);
  });

  it("never classifies socket tags or malformed specs as widgets", () => {
    for (const tag of ["MODEL", "IMAGE", "LATENT", "CLIP", "CONDITIONING", "SIGMAS", "MY_CUSTOM_SOCKET",]) {
      expect(isWidgetSpec([tag,],),).toBe(false,);
    }

    for (const bad of [undefined, null, "INT", 42, {}, [], [42,], [null,],]) {
      expect(isWidgetSpec(bad,),).toBe(false,);
    }
  });
});

describe("dynamicComboOptions", () => {
  it("returns branches in declaration order with required-then-optional inputs", () => {
    expect(isDynamicComboSpec(DYN_SPEC,),).toBe(true,);
    const branches = dynamicComboOptions(DYN_SPEC,);
    expect(branches?.map((b,) => b.key),).toEqual(["png", "exr",],);
    expect(branches?.[1]?.inputs.map((i,) => i.name),).toEqual(["bit_depth", "float_format", "preview",],);
    expect(branches?.[0]?.inputs[0]?.spec,).toEqual(["INT", { default: 8, },],);
  });

  it("fails closed (undefined) on malformed dynamic-combo specs", () => {
    expect(isDynamicComboSpec(["COMBO",],),).toBe(false,);
    expect(isDynamicComboSpec(undefined,),).toBe(false,);
    const malformed: unknown[] = [
      ["COMFY_DYNAMICCOMBO_V3",],
      ["COMFY_DYNAMICCOMBO_V3", null,],
      ["COMFY_DYNAMICCOMBO_V3", {},],
      ["COMFY_DYNAMICCOMBO_V3", { options: "png", },],
      ["COMFY_DYNAMICCOMBO_V3", { options: [null,], },],
      ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: 7, inputs: {}, },], },],
      ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "png", inputs: { required: [], }, },], },],
      ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "png", inputs: { optional: null, }, },], },],
      ["INT",],
      "COMFY_DYNAMICCOMBO_V3",
      null,
    ];

    for (const spec of malformed) {
      expect(dynamicComboOptions(spec,),).toBeUndefined();
    }
  });

  it("accepts an empty option list as zero branches", () => {
    expect(dynamicComboOptions(["COMFY_DYNAMICCOMBO_V3", { options: [], },],),).toEqual([],);
  });
});

describe("widgetOrder / phantom widgets", () => {
  it("lists widget inputs in declaration order, skipping sockets, with phantom spliced", () => {
    const info: ObjectInfoClass = {
      input: {
        required: {
          model: ["MODEL",],
          seed: ["INT",],
          positive: ["CONDITIONING",],
          steps: ["INT",],
          sampler_name: [["euler",],],
        },
        optional: { latent: ["LATENT",], cfg: ["FLOAT",], },
      },
    };

    expect(widgetOrder(info, "KSampler",),).toEqual([
      "seed",
      "control_after_generate",
      "steps",
      "sampler_name",
      "cfg",
    ],);
  });

  it("splices phantoms after their anchor, or at the end when the anchor is absent", () => {
    expect(splicePhantoms(["seed", "steps",], "KSampler",),).toEqual(["seed", "control_after_generate", "steps",],);
    expect(splicePhantoms(["image",], "LoadImage",),).toEqual(["image", "upload",],);
    expect(splicePhantoms(["steps",], "KSampler",),).toEqual(["steps", "control_after_generate",],);
    expect(splicePhantoms(["seed", "control_after_generate",], "KSampler",),).toEqual([
      "seed",
      "control_after_generate",
    ],);

    expect(splicePhantoms(["seed",], "SomeOtherNode",),).toEqual(["seed",],);
    expect(phantomWidgets("KSampler",),).toEqual(["control_after_generate",],);
    expect(phantomWidgets("LoadImage",),).toEqual(["upload",],);
    expect(phantomWidgets("NoSuchNode",),).toEqual([],);
  });

  it("expands only the selected dynamic branch, recursively by dotted name", () => {
    expect(widgetOrder(INFO, "Other", new Map([["format", "exr",],],),),)
      .toEqual(["seed", "steps", "format", "format.bit_depth", "format.float_format", "format.preview", "strength",],);

    expect(widgetOrder(INFO, "Other", new Map([["format", "png",],],),),)
      .toEqual(["seed", "steps", "format", "format.bit_depth", "format.compression", "strength",],);

    expect(widgetOrder(INFO, "Other", new Map([["format", "tiff",],],),),)
      .toEqual(["seed", "steps", "format", "strength",],);

    expect(widgetOrder(INFO, "Other",),).toEqual(["seed", "steps", "format", "strength",],);
  });

  it("drops unselected branch names but never a name the selected branch also owns", () => {
    const dropped = unselectedDynamicBranchNames(INFO, new Map([["format", "exr",],],),);
    expect([...dropped,].sort(),).toEqual(["format.compression",],);
    expect(unselectedDynamicBranchNames(INFO, new Map([["format", "tiff",],],),).size,).toBe(0,);
    expect(unselectedDynamicBranchNames(INFO, new Map(),).size,).toBe(0,);
    expect(unselectedDynamicBranchNames({}, new Map(),).size,).toBe(0,);
  });

  it("never throws on malformed specs or missing groups", () => {
    const broken: ObjectInfoClass = {
      input: {
        required: {
          a: null as unknown as readonly unknown[],
          b: "INT" as unknown as readonly unknown[],
          c: [] as readonly unknown[],
          d: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: 1, },], },],
        },
      },
    };

    expect(() => widgetOrder(broken, "KSampler", new Map([["d", "x",],],),)).not.toThrow();
    expect(() => unselectedDynamicBranchNames(broken, new Map([["d", "x",],],),)).not.toThrow();
    expect(widgetOrder({}, "KSampler",),).toEqual(["control_after_generate",],);
  });
});

describe("pinned fixture snapshot (real /object_info capture)", () => {
  it("derives KSampler widget order with its seed phantom", () => {
    const snap = fixtureSnapshot();
    const ksampler = lookupClass(snap, "KSampler",);
    expect(ksampler,).toBeDefined();
    expect(widgetOrder(ksampler as ObjectInfoClass, "KSampler",),).toEqual([
      "seed",
      "control_after_generate",
      "steps",
      "cfg",
      "sampler_name",
      "scheduler",
      "denoise",
    ],);

    expect(lookupClass(snap, "DefinitelyNotAComfyClass",),).toBeUndefined();
  });

  it("expands SaveImageAdvanced format branches from the capture", () => {
    const snap = fixtureSnapshot();
    const save = lookupClass(snap, "SaveImageAdvanced",) as ObjectInfoClass;
    const format = inputSpec(save, "format",);
    expect(isDynamicComboSpec(format,),).toBe(true,);
    expect(dynamicComboOptions(format,)?.map((b,) => b.key),).toEqual(["png", "exr", "avif",],);
    const pngOrder = widgetOrder(save, "SaveImageAdvanced", new Map([["format", "png",],],),);
    expect(pngOrder[0],).toBe("filename_prefix",);
    expect(pngOrder,).toContain("format",);
    expect(pngOrder.some((name,) => name.startsWith("format.",)),).toBe(true,);
  });
});
