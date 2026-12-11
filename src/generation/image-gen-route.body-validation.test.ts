// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Numeric body contract for POST /generation/image. Invalid fields return
 * 400 before getDatabase()/quota/provider work, so no DB handle or HTTP stub
 * is needed (same pattern as image-gen-route.lora-validation.test.ts).
 */
import { expect, it, } from "bun:test";
import { ImageGenNumericBody, validateImageGenNumericBody, } from "./image-gen-body";
import { handleImageGeneration, } from "./image-gen-route";

it("rejects a width that is not a positive multiple of 32 with 400", async () => {
  const res = await handleImageGeneration({ prompt: "x", width: 500, }, undefined, "user-1",);
  expect(res.status,).toBe(400,);
  const body = await res.json() as { error: string };
  expect(body.error,).toContain("width",);
});

it("rejects an out-of-band or zero n with 400", async () => {
  for (const n of [0, 5, 2.5,]) {
    const res = await handleImageGeneration({ prompt: "x", n, }, undefined, "user-1",);
    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("n",);
  }
});

it("rejects non-numeric and non-finite steps/cfgScale/seed with 400", async () => {
  const cases: Array<Record<string, unknown>> = [
    { steps: "20", },
    { cfgScale: Number.NaN, },
    { seed: Number.POSITIVE_INFINITY, },
  ];

  for (const extra of cases) {
    const res = await handleImageGeneration({ prompt: "x", ...extra, }, undefined, "user-1",);
    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("Invalid request field",);
  }
});

it("rejects a negative or fractional width with 400", async () => {
  for (const width of [-32, 512.5, "512",]) {
    const res = await handleImageGeneration({ prompt: "x", width, }, undefined, "user-1",);
    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("width",);
  }
});

it("accepts valid numeric bodies directly against the schema export", () => {
  expect(ImageGenNumericBody.type,).toBe("object",);
  expect(validateImageGenNumericBody({},).ok,).toBe(true,);
  expect(
    validateImageGenNumericBody({ width: 512, height: 512, n: 2, steps: 20, cfgScale: 7, seed: 1, },).ok,
  ).toBe(true,);
});

it("names the offending field for each malformed numeric body", () => {
  const cases: Array<[Record<string, unknown>, string,]> = [
    [{ width: 500, }, "width",],
    [{ height: "512", }, "height",],
    [{ n: 0, }, "n",],
    [{ steps: Number.NaN, }, "steps",],
    [{ cfgScale: Number.POSITIVE_INFINITY, }, "cfgScale",],
    [{ seed: "1", }, "seed",],
  ];

  for (const [extra, field,] of cases) {
    const check = validateImageGenNumericBody(extra,);
    expect(check.ok,).toBe(false,);
    if (!check.ok) {
      expect(check.fields,).toContain(field,);
    }
  }
});
