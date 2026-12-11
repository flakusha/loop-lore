// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for integrations/honkbox/image-request-values.ts — the size, hires
 * and clamp helpers that keep a request inside honkbox's published limits.
 *
 * Resource contract: the helpers are pure, so the test owns no resource — no
 * file, no network, no shared state.
 */

import { describe, expect, test, } from "bun:test";
import type { ImageGenOptions, } from "../../generation/image-engine";
import { clampFinite, honkboxHiresFix, honkboxSize, warn, } from "./image-request-values";

/** The smallest option bag the helpers read. */
const BASE: ImageGenOptions = { prompt: "a cat", n: 1, outputFormat: "png", };

describe("clampFinite", () => {
  test("keeps a value inside the range", () => {
    expect(clampFinite(5, { min: 1, max: 30, },),).toBe(5,);
  });

  test("clamps a value outside the range", () => {
    expect(clampFinite(99, { min: 1, max: 30, },),).toBe(30,);
    expect(clampFinite(-4, { min: 1, max: 30, },),).toBe(1,);
  });

  test("drops a value that is not a finite number", () => {
    expect(clampFinite(Number.NaN, { min: 1, max: 30, },),).toBeUndefined();
    expect(clampFinite(undefined, { min: 1, max: 30, },),).toBeUndefined();
  });
});

describe("honkboxSize", () => {
  test("prefers the numeric dimensions over the size string", () => {
    expect(honkboxSize({ ...BASE, size: "256x256", width: 512, height: 768, },),).toEqual({
      size: "512x768",
      width: 512,
      height: 768,
      edge: 768,
    },);
  });

  test("falls back to the size string", () => {
    expect(honkboxSize({ ...BASE, size: "512x256", },),).toEqual({
      size: "512x256",
      width: 512,
      height: 256,
      edge: 512,
    },);
  });

  test("falls back to the server default when nothing is requested", () => {
    expect(honkboxSize(BASE,),).toEqual({
      size: "1024x1024",
      width: 1024,
      height: 1024,
      edge: 1024,
    },);
  });

  test("falls back to the default when the size string is not WxH", () => {
    expect(honkboxSize({ ...BASE, size: "square", },).size,).toBe("1024x1024",);
  });

  test("caps an edge at the server maximum", () => {
    expect(honkboxSize({ ...BASE, size: "99999x99999", },).size,).toBe("2048x2048",);
    expect(honkboxSize({ ...BASE, width: 99999, },).size,).toBe("2048x1024",);
  });
});

describe("honkboxHiresFix", () => {
  test("is absent when hires is off", () => {
    expect(honkboxHiresFix(BASE, 1024,),).toBeUndefined();
  });

  test("clamps the scale into the published range", () => {
    expect(honkboxHiresFix({ ...BASE, enableHr: true, hrScale: 9, }, 512,),).toEqual({ scale: 4, },);
  });

  test("caps the scale so the hires target fits the server maximum", () => {
    expect(honkboxHiresFix({ ...BASE, enableHr: true, hrScale: 3, }, 1024,),).toEqual({ scale: 2, },);
    expect(honkboxHiresFix({ ...BASE, enableHr: true, }, 1536,),).toEqual({ scale: 1, },);
  });

  test("drops the hires fix when even the smallest scale does not fit", () => {
    expect(honkboxHiresFix({ ...BASE, enableHr: true, }, 4096,),).toBeUndefined();
  });

  test("clamps the denoise strength", () => {
    expect(honkboxHiresFix({ ...BASE, enableHr: true, denoise: 0, }, 1024,),).toEqual({ denoise: 0.01, },);
  });
});

describe("warn", () => {
  test("does not throw before logger init", () => {
    expect(() => warn("msg", { k: 1, },)).not.toThrow();
  });
});
